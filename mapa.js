/* Mapa de puntos de venta: Leaflet + markercluster + Google Sheets (CSV) */
(function () {
  'use strict';

  var CFG = window.MAPA_PV_CONFIG || {};
  var CSV_URL = CFG.csvUrl || '';
  var TILE_URL = CFG.tileUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var TILE_ATTR = CFG.tileAttribution || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  var PAGE = 50;

  var root = document.getElementById('pv-app');
  if (!root || !window.L) return;
  var elInput = root.querySelector('.pv-input');
  var elCount = root.querySelector('.pv-count');
  var elList = root.querySelector('.pv-list');
  var elMap = root.querySelector('.pv-map');

  var PIN_SVG = '<svg viewBox="0 0 24 30" fill="currentColor" aria-hidden="true"><path d="M12 0C5.4 0 0 5.2 0 11.6 0 20 12 30 12 30s12-10 12-18.4C24 5.2 18.6 0 12 0zm0 16a4.4 4.4 0 1 1 0-8.8 4.4 4.4 0 0 1 0 8.8z"/></svg>';

  /* ---------- utilidades ---------- */
  function norm(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v) { // acepta -34.60 y -34,60; rechaza -34.603.722 (puntos de miles) en vez de ubicarlo mal
    var s = String(v == null ? '' : v).trim();
    if (!/^-?\d+([.,]\d+)?$/.test(s)) return NaN;
    return parseFloat(s.replace(',', '.'));
  }
  function fmt(n) { return n.toLocaleString('es-AR'); }

  function parseCSV(text) { // respeta comillas, comas y saltos de línea dentro de celdas
    var rows = [], row = [], f = '', q = false, i, c;
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    for (i = 0; i < text.length; i++) {
      c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(f); f = ''; rows.push(row); row = [];
      } else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows;
  }

  /* ---------- mapa ---------- */
  var map = L.map(elMap, { minZoom: 2, maxZoom: 19, worldCopyJump: true }).setView([-38, -63], 4);
  var STYLE = CFG.style || 'https://tiles.openfreemap.org/styles/positron'; // OpenFreeMap Positron (sin API key)
  var OFM_ATTR = '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
  var vectorOk = false;
  try {
    if (L.maplibreGL && window.maplibregl) {
      L.maplibreGL({ style: STYLE, attribution: OFM_ATTR }).addTo(map);
      vectorOk = true;
    }
  } catch (e) { console.error('Mapa PV: falló el mapa vectorial', e); }
  if (!vectorOk) { // plan B: mapa de OpenStreetMap, para que los puntos se vean igual
    console.warn('Mapa PV: uso mapa base de respaldo.');
    L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTR }).addTo(map);
  }

  var pinIcon = L.divIcon({ className: 'pv-pin', html: PIN_SVG, iconSize: [28, 36], iconAnchor: [14, 34], popupAnchor: [0, -32] });

  var cluster = L.markerClusterGroup({
    chunkedLoading: true,
    chunkInterval: 100,
    chunkDelay: 30,
    maxClusterRadius: 60,
    showCoverageOnHover: false,
    removeOutsideVisibleBounds: true,
    iconCreateFunction: function (c) {
      var n = c.getChildCount();
      var s = n < 100 ? 44 : n < 1000 ? 54 : 64;
      return L.divIcon({ className: 'pv-cluster', html: '<span>' + fmt(n) + '</span>', iconSize: [s, s] });
    }
  });
  map.addLayer(cluster);

  /* ---------- datos ---------- */
  var ITEMS = [], filtered = [], shown = 0, activeLi = null;

  function popupHtml(it) {
    var dir = 'https://www.google.com/maps/dir/?api=1&destination=' + it.lat + ',' + it.lng;
    return '<div class="pv-pop"><div class="pv-pop-head"><span class="pv-pop-name">' + esc(it.nombre) + '</span>' +
      (it.provincia ? '<span class="pv-pop-prov">' + esc(it.provincia) + '</span>' : '') + '</div>' +
      '<div class="pv-pop-addr">' + esc(it.direccion) + '</div>' +
      '<a class="pv-pop-link" href="' + dir + '" target="_blank" rel="noopener">Cómo llegar →</a></div>';
  }

  function load() {
    if (!CSV_URL) { elCount.textContent = 'Falta configurar la URL de la hoja.'; return; }
    elCount.textContent = 'Cargando puntos de venta…';
    var bust = (CSV_URL.indexOf('?') > -1 ? '&' : '?') + 't=' + Math.floor(Date.now() / 300000); // nueva copia cada 5 min
    fetch(CSV_URL + bust)
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); })
      .then(build)
      .catch(function (e) {
        console.error('Mapa PV:', e);
        elCount.textContent = 'No se pudieron cargar los puntos de venta. Intentá de nuevo en unos minutos.';
      });
  }

  function build(text) {
    var rows = parseCSV(text), head = (rows.shift() || []).map(norm), idx = {}, skipped = 0;
    var alias = { pais: ['pais'], provincia: ['provincia'], nombre: ['nombre'], direccion: ['direccion'], lat: ['lat', 'latitud'], lng: ['lng', 'lon', 'longitud'] };
    Object.keys(alias).forEach(function (k) {
      idx[k] = -1;
      alias[k].forEach(function (a) { if (idx[k] < 0) idx[k] = head.indexOf(a); });
    });
    if (idx.lat < 0 || idx.lng < 0 || idx.nombre < 0) {
      elCount.textContent = 'La hoja no tiene las columnas esperadas (pais, provincia, nombre, direccion, lat, lng).';
      return;
    }
    function get(r, k) { return idx[k] > -1 ? (r[idx[k]] || '').trim() : ''; }

    rows.forEach(function (r) {
      var lat = num(get(r, 'lat')), lng = num(get(r, 'lng'));
      if (!isFinite(lat) || !isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180 || !get(r, 'nombre')) { skipped++; return; }
      var it = { pais: get(r, 'pais'), provincia: get(r, 'provincia'), nombre: get(r, 'nombre'), direccion: get(r, 'direccion'), lat: lat, lng: lng };
      it.key = norm([it.pais, it.provincia, it.nombre, it.direccion].join(' '));
      it.sort = norm(it.nombre);
      it.marker = L.marker([lat, lng], { icon: pinIcon, title: it.nombre }).bindPopup(function () { return popupHtml(it); }, { maxWidth: 300, minWidth: 200 });
      ITEMS.push(it);
    });
    if (skipped) console.warn('Mapa PV: ' + skipped + ' filas ignoradas (coordenadas o nombre inválidos).');
    ITEMS.sort(function (a, b) { return a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0; });
    apply(true);
  }

  /* ---------- filtro y listado ---------- */
  function apply(fit) {
    var terms = norm(elInput.value).split(/\s+/).filter(Boolean);
    filtered = !terms.length ? ITEMS : ITEMS.filter(function (it) {
      return terms.every(function (t) { return it.key.indexOf(t) > -1; });
    });

    cluster.clearLayers();
    cluster.addLayers(filtered.map(function (it) { return it.marker; }));

    elCount.textContent = '';
    elList.innerHTML = '';
    elList.scrollTop = 0;
    shown = 0;
    activeLi = null;
    if (!filtered.length) {
      elList.innerHTML = '<li class="pv-empty">No encontramos puntos de venta con esa búsqueda. Probá con otro país, provincia o nombre.</li>';
      return;
    }
    more();
    if (fit) map.fitBounds(L.latLngBounds(filtered.map(function (it) { return [it.lat, it.lng]; })), { padding: [40, 40], maxZoom: 15 });
  }

  function more() {
    var frag = document.createDocumentFragment(), end = Math.min(shown + PAGE, filtered.length);
    for (; shown < end; shown++) frag.appendChild(itemEl(filtered[shown]));
    elList.appendChild(frag);
  }

  function itemEl(it) {
    var li = document.createElement('li');
    li.className = 'pv-item';
    li.innerHTML = '<button type="button">' + PIN_SVG + '<span class="pv-text"><span class="pv-head"><span class="pv-name">' + esc(it.nombre) + '</span>' +
      (it.provincia ? '<span class="pv-prov">' + esc(it.provincia) + '</span>' : '') + '</span><span class="pv-addr">' + esc(it.direccion) + '</span></span></button>';
    li.firstChild.addEventListener('click', function () {
      if (activeLi) activeLi.classList.remove('is-active');
      li.classList.add('is-active');
      activeLi = li;
      if (window.matchMedia('(max-width: 767px)').matches) elMap.scrollIntoView({ behavior: 'smooth', block: 'center' });
      map.closePopup();
      cluster.zoomToShowLayer(it.marker, function () { it.marker.openPopup(); });
    });
    return li;
  }

  elList.addEventListener('scroll', function () { // scroll infinito
    if (shown < filtered.length && elList.scrollTop + elList.clientHeight > elList.scrollHeight - 200) more();
  });



  /* ===== AGREGADO: vistas lista/mapa + buscador país → provincia ===== */
  /* Pegar este bloque justo ANTES de la línea "load();" del final. Redefine apply() e itemEl(); las funciones anteriores del mismo nombre quedan sin efecto. */
  var country = '', province = '', view = 'list';
  function fitAll() {
    if (filtered.length) map.fitBounds(L.latLngBounds(filtered.map(function (it) { return [it.lat, it.lng]; })), { padding: [40, 40], maxZoom: 15 });
  }
  var elField = root.querySelector('.pv-field'), elOpts = root.querySelector('.pv-options'), elChips = root.querySelector('.pv-chips');
  var X_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M9 9l6 6M15 9l-6 6"/></svg>';
  function uniq(arr) {
    var seen = {};
    return arr.filter(function (v) { if (!v || seen[v]) return false; seen[v] = 1; return true; })
      .sort(function (a, b) { return a.localeCompare(b, 'es'); });
  }

  var triggers = [].slice.call(document.querySelectorAll('[data-pv-view]'));
  function setView(v, fit) {
    view = v;
    root.setAttribute('data-view', v);
    elMap.setAttribute('aria-hidden', v === 'map' ? 'false' : 'true');
    triggers.forEach(function (t) {
      var on = t.getAttribute('data-pv-view') === v;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    setTimeout(function () { map.invalidateSize(); if (fit) fitAll(); }, 60);
  }
  triggers.forEach(function (t) {
    t.addEventListener('click', function (e) { e.preventDefault(); setView(t.getAttribute('data-pv-view'), true); });
  });
  function goTo(it) {
    setView('map', false);
    map.closePopup();
    setTimeout(function () { cluster.zoomToShowLayer(it.marker, function () { it.marker.openPopup(); }); }, 140);
  }

  /* ---------- filtro y listado ---------- */
  function apply(fit) {
    filtered = ITEMS.filter(function (it) { return (!country || it.pais === country) && (!province || it.provincia === province); });
    cluster.clearLayers();
    cluster.addLayers(filtered.map(function (it) { return it.marker; }));
    elCount.textContent = filtered.length ? '' : 'No encontramos puntos de venta para esta búsqueda.';
    elList.innerHTML = '';
    elList.scrollTop = 0;
    shown = 0;
    if (!filtered.length) return;
    more();
    if (fit) fitAll();
  }

  function itemEl(it) {
    var li = document.createElement('li');
    li.className = 'pv-item';
    li.innerHTML = '<div class="pv-head"><span class="pv-name">' + esc(it.nombre) + '</span>' +
      (it.provincia ? '<span class="pv-prov">' + esc(it.provincia) + '</span>' : '') + '</div>' +
      '<div class="pv-addr">' + esc(it.direccion) + '</div>' +
      '<button type="button" class="pv-btn">Ver mapa</button>';
    li.querySelector('.pv-btn').addEventListener('click', function () { goTo(it); });
    return li;
  }

  /* ---------- buscador: primero país, después provincia ---------- */
  var opts = [], active = -1, isOpen = false;

  function sources() { // opciones del paso actual
    if (!country) return uniq(ITEMS.map(function (i) { return i.pais; }));
    return uniq(ITEMS.filter(function (i) { return i.pais === country; }).map(function (i) { return i.provincia; }));
  }
  function updateField() {
    var done = country && (province || !sources().length);
    elField.hidden = !!done;
    var label = country ? 'Buscar por provincia' : 'Buscar por país';
    elInput.placeholder = label;
    elInput.setAttribute('aria-label', country ? label + ' de ' + country : label);
  }
  function setOpen(b) {
    isOpen = b;
    elOpts.hidden = !b;
    elInput.setAttribute('aria-expanded', b ? 'true' : 'false');
    if (!b) elInput.removeAttribute('aria-activedescendant');
  }
  function highlight(i) {
    active = i;
    [].forEach.call(elOpts.children, function (li, n) { li.setAttribute('aria-selected', n === i ? 'true' : 'false'); });
    if (i > -1 && elOpts.children[i]) {
      elInput.setAttribute('aria-activedescendant', 'pv-opt-' + i);
      elOpts.children[i].scrollIntoView({ block: 'nearest' });
    }
  }
  function renderOptions() {
    if (!ITEMS.length) { setOpen(false); return; } // todavía no cargó la hoja
    var q = norm(elInput.value), starts = [], has = [];
    sources().forEach(function (v) {
      var n = norm(v);
      if (!q || n.indexOf(q) === 0) starts.push(v); else if (n.indexOf(q) > -1) has.push(v);
    });
    opts = starts.concat(has);
    elOpts.innerHTML = opts.length
      ? opts.map(function (v, i) { return '<li class="pv-option" role="option" id="pv-opt-' + i + '" data-i="' + i + '" aria-selected="false">' + esc(v) + '</li>'; }).join('')
      : '<li class="pv-option pv-option--empty" aria-disabled="true">No encontramos coincidencias</li>';
    setOpen(true);
    highlight(opts.length && q ? 0 : -1);
  }
  function choose(i) {
    if (!opts[i]) return;
    if (!country) { country = opts[i]; province = ''; } else province = opts[i];
    elInput.value = '';
    renderChips(); updateField(); apply(true);
    if (!elField.hidden) { renderOptions(); return; } // sigue con la provincia
    setOpen(false);
    var b = elChips.querySelector('[data-remove="province"]') || elChips.querySelector('[data-remove="country"]');
    if (b) b.focus();
  }

  elInput.addEventListener('focus', renderOptions);
  elInput.addEventListener('click', function () { if (!isOpen) renderOptions(); });
  elInput.addEventListener('input', renderOptions);
  elInput.addEventListener('blur', function () { setTimeout(function () { setOpen(false); }, 120); });
  elInput.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (!isOpen) renderOptions(); else highlight(Math.min(active + 1, opts.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(Math.max(active - 1, 0)); }
    else if (e.key === 'Enter') { if (isOpen && active > -1) { e.preventDefault(); choose(active); } }
    else if (e.key === 'Escape') { setOpen(false); }
    else if (e.key === 'Backspace' && !elInput.value && country) { removeCountry(); }
  });
  elOpts.addEventListener('mousedown', function (e) { // mousedown: así el campo no pierde el foco antes de elegir
    e.preventDefault();
    var li = e.target.closest('.pv-option');
    if (li && li.hasAttribute('data-i')) choose(+li.getAttribute('data-i'));
  });

  /* ---------- filtros elegidos (se quitan con la X) ---------- */
  function chip(kind, label, text) {
    return '<div class="pv-chip pv-chip--' + kind + '"><span class="pv-chip-text">' + esc(text) + '</span>' +
      '<button type="button" class="pv-chip-x" data-remove="' + kind + '" aria-label="Quitar ' + label + ' ' + esc(text) + '">' + X_SVG + '</button></div>';
  }
  function renderChips() {
    elChips.innerHTML = (country ? chip('country', 'país', country) : '') + (province ? chip('province', 'provincia', province) : '');
  }
  function afterRemove() { renderChips(); updateField(); apply(true); elInput.focus(); renderOptions(); }
  function removeCountry() { country = ''; province = ''; afterRemove(); }
  function removeProvince() { province = ''; afterRemove(); }
  elChips.addEventListener('click', function (e) {
    var b = e.target.closest('[data-remove]');
    if (!b) return;
    if (b.getAttribute('data-remove') === 'country') removeCountry(); else removeProvince();
  });

  setView(CFG.defaultView === 'map' ? 'map' : 'list', false);
  updateField();
  /* ===== FIN DEL AGREGADO ===== */

  load();
})();
