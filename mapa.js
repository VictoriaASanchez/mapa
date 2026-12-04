/* Mapa de puntos de venta: Leaflet + markercluster + Google Sheets (CSV) */
(function () {
  'use strict';

  var CFG = window.MAPA_PV_CONFIG || {};
  var CSV_URL = CFG.csvUrl || '';
  var TILE_URL = CFG.tileUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var TILE_ATTR = CFG.tileAttribution || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
  var PAGE = 50;   // locales que se cargan por tanda en la lista
  var NEAR = 8;    // cuántos locales cercanos se encuadran al abrir con la ubicación del usuario

  var root = document.getElementById('pv-app');
  if (!root || !window.L) return;
  function $(s) { return root.querySelector(s); }
  var elCount = $('.pv-count'), elList = $('.pv-list'), elMap = $('.pv-map'), elToggle = $('.pv-toggle');
  var elSelect = $('.pv-select'), elSelText = $('.pv-select-text'), elDrop = $('.pv-drop'), elQ = $('.pv-q'), elOpts = $('.pv-options');
  if (!elCount || !elList || !elMap || !elToggle || !elSelect || !elSelText || !elDrop || !elQ || !elOpts) {
    console.error('Mapa PV: el HTML del Embed no está actualizado.');
    if (elCount) elCount.textContent = 'Falta actualizar el HTML del mapa en Webflow.';
    return;
  }

  var PIN_SVG = '<svg viewBox="0 0 24 30" fill="currentColor" aria-hidden="true"><path d="M12 0C5.4 0 0 5.2 0 11.6 0 20 12 30 12 30s12-10 12-18.4C24 5.2 18.6 0 12 0zm0 16a4.4 4.4 0 1 1 0-8.8 4.4 4.4 0 0 1 0 8.8z"/></svg>';

  /* ---------- utilidades ---------- */
  function norm(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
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
  function kmBetween(a, b, c, d) { // distancia en km entre dos coordenadas
    var p = Math.PI / 180, x = Math.sin((c - a) * p / 2), y = Math.sin((d - b) * p / 2);
    var h = x * x + Math.cos(a * p) * Math.cos(c * p) * y * y;
    return 12742 * Math.asin(Math.sqrt(h));
  }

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
  var STYLE = CFG.style || 'https://tiles.openfreemap.org/styles/bright'; // OpenFreeMap Bright (sin API key)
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

  // el mapa se reacomoda solo cuando cambia su tamaño (al ocultar/mostrar el panel, girar el celular, etc.)
  if (window.ResizeObserver) {
    var rz = 0;
    new ResizeObserver(function () {
      cancelAnimationFrame(rz);
      rz = requestAnimationFrame(function () { map.invalidateSize(); });
    }).observe(elMap);
  }

  /* ---------- países en cualquier idioma ---------- */
  // El nombre del país en la hoja puede estar en cualquier idioma ("Brasil", "Finland"...). Se lo convierte a su código ISO
  // y de ahí se obtiene el nombre en el idioma de la página y en muchos otros, para poder buscarlo escribiendo en cualquiera.
  var ISO_EXTRA = { // nombres de uso común que no coinciden con el nombre estándar (sin tildes, en minúscula)
    'la reunion': 'RE', 'emiratos arabes': 'AE', 'polinesia': 'PF', 'polynesia': 'PF', 'arabia saudita': 'SA', 'inglaterra': 'GB', 'escocia': 'GB', 'gales': 'GB',
    'gran bretana': 'GB', 'eeuu': 'US', 'ee uu': 'US', 'usa': 'US', 'uk': 'GB', 'holanda': 'NL', 'republica checa': 'CZ', 'macedonia': 'MK', 'birmania': 'MM', 'corea': 'KR'
  };
  var SEARCH_LANGS = ['es', 'en', 'pt', 'fr', 'de', 'it', 'nl', 'ru', 'zh', 'ja', 'ko', 'ar', 'tr', 'pl', 'sv', 'he', 'el', 'uk', 'hi', 'cs', 'da', 'fi', 'no', 'hu', 'ro', 'bg', 'id', 'th', 'vi'];
  var DN = {}, REV = null, ISO_CACHE = {};

  function weglotLang() { // idioma que está viendo la persona según Weglot (el atributo lang de la página no siempre cambia)
    try { var l = window.Weglot && Weglot.getCurrentLang && Weglot.getCurrentLang(); return l ? String(l).slice(0, 2).toLowerCase() : ''; } catch (e) { return ''; }
  }
  function pageLang() { return String(CFG.lang || weglotLang() || document.documentElement.lang || 'es').slice(0, 2).toLowerCase(); }
  function regionName(code, lang) {
    var n = '';
    try {
      if (!(lang in DN)) DN[lang] = (window.Intl && Intl.DisplayNames) ? new Intl.DisplayNames([lang], { type: 'region' }) : null;
      n = DN[lang] ? DN[lang].of(code) : '';
    } catch (e) {}
    return n && n !== code ? n : '';
  }
  function isoOf(v) {
    var k = norm(v);
    if (k in ISO_CACHE) return ISO_CACHE[k];
    var code = ISO_EXTRA[k] || '';
    if (!code && window.Intl && Intl.DisplayNames) {
      if (!REV) { // tabla inversa nombre → código, en español e inglés (se arma una sola vez)
        REV = {};
        ['es', 'en'].forEach(function (l) {
          for (var a = 65; a < 91; a++) for (var b = 65; b < 91; b++) {
            var c = String.fromCharCode(a, b), n = norm(regionName(c, l));
            if (n && !REV[n]) REV[n] = c;
          }
        });
      }
      code = REV[k] || '';
    }
    return (ISO_CACHE[k] = code);
  }
  function countryLabel(raw, code) { // nombre que ve la persona, en el idioma de la página
    return (code && regionName(code, pageLang())) || raw;
  }
  function countryAliases(raws, code) { // todos los nombres con los que se puede buscar ese país
    var out = raws.map(norm);
    if (code) Object.keys(ISO_EXTRA).forEach(function (k) { if (ISO_EXTRA[k] === code && out.indexOf(k) < 0) out.push(k); });
    if (code === 'GB') out.push('england', 'britain', 'great britain', 'scotland', 'wales');
    if (code) SEARCH_LANGS.concat([pageLang()]).forEach(function (l) {
      var n = norm(regionName(code, l));
      if (n && out.indexOf(n) < 0) out.push(n);
    });
    return out;
  }

  /* ---------- datos ---------- */
  var ITEMS = [], filtered = [], shown = 0, activeLi = null;
  var COUNTRIES = [], country = '', markersFor = null;
  var userPos = null, userDot = null;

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
      var it = { pais: get(r, 'pais'), provincia: get(r, 'provincia'), nombre: get(r, 'nombre'), direccion: get(r, 'direccion'), lat: lat, lng: lng, d: null };
      it.sort = norm(it.nombre);
      it.iso = isoOf(it.pais);
      it.ck = it.iso || norm(it.pais); // clave del país: el código ISO, o el texto de la hoja si no se reconoce
      it.marker = L.marker([lat, lng], { icon: pinIcon, title: it.nombre }).bindPopup(function () { return popupHtml(it); }, { maxWidth: 340, minWidth: 280 });
      ITEMS.push(it);
    });
    if (skipped) console.warn('Mapa PV: ' + skipped + ' filas ignoradas (coordenadas o nombre inválidos).');
    ITEMS.sort(function (a, b) { return a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0; });
    buildCountries();
    if (ddOpen) renderOptions();
    distances();
    apply(true);
  }

  /* ---------- geolocalización automática ---------- */
  function distances() {
    if (userPos) ITEMS.forEach(function (it) { it.d = kmBetween(userPos[0], userPos[1], it.lat, it.lng); });
  }
  function locate() {
    if (CFG.geolocate === false || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(function (p) {
      userPos = [p.coords.latitude, p.coords.longitude];
      if (userDot) map.removeLayer(userDot);
      userDot = L.circleMarker(userPos, { radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1, interactive: false }).addTo(map);
      if (ITEMS.length) { distances(); apply(!country); } // si ya eligió un país, no le movemos el mapa
    }, function () { /* sin permiso o sin señal: queda la vista general */ }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
  }
  function fmtKm(d) {
    if (d < 1) return Math.max(10, Math.round(d * 100) * 10) + ' m';
    return d.toLocaleString(pageLang(), { maximumFractionDigits: d < 10 ? 1 : 0 }) + ' km';
  }

  /* ---------- filtro, listado y encuadre ---------- */
  function apply(fit) {
    filtered = ITEMS.filter(function (it) { return !country || it.ck === country; });
    if (userPos) filtered.sort(function (a, b) { return a.d - b.d; }); // los más cercanos primero

    if (markersFor !== country) { // los pines solo se vuelven a cargar si cambió el país
      markersFor = country;
      cluster.clearLayers();
      cluster.addLayers(filtered.map(function (it) { return it.marker; }));
    }

    elCount.textContent = '';
    elList.innerHTML = '';
    elList.scrollTop = 0;
    shown = 0;
    activeLi = null;
    if (!filtered.length) {
      elList.innerHTML = '<li class="pv-empty">No encontramos puntos de venta para este país.</li>';
      return;
    }
    more();
    if (fit) fitView();
  }

  function fitView() {
    if (!filtered.length) return;
    var near = !country && userPos; // sin país elegido y con ubicación: se muestra lo más cercano
    var pts = near ? filtered.slice(0, NEAR) : filtered;
    var b = L.latLngBounds(pts.map(function (it) { return [it.lat, it.lng]; }));
    if (near) b.extend(userPos);
    map.fitBounds(b, { padding: [40, 40], maxZoom: 15 });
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
      (it.provincia ? '<span class="pv-prov">' + esc(it.provincia) + '</span>' : '') + '</span><span class="pv-addr">' + esc(it.direccion) + '</span>' +
      (it.d != null ? '<span class="pv-dist" data-wg-notranslate="true">' + fmtKm(it.d) + '</span>' : '') + '</span></button>';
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

  /* ---------- desplegable de países con buscador ---------- */
  var elSelVal = $('.pv-select-value'), elAll = $('.pv-all');
  if (!elSelVal) { elSelVal = document.createElement('span'); elSelVal.className = 'pv-select-value'; elSelVal.setAttribute('data-wg-notranslate', 'true'); elSelVal.hidden = true; elSelText.parentNode.insertBefore(elSelVal, elSelText.nextSibling); }
  if (!elAll) { elAll = document.createElement('span'); elAll.className = 'pv-all'; elAll.hidden = true; elAll.textContent = 'Todos los países'; elSelect.parentNode.appendChild(elAll); }
  var ddOpen = false, ddList = [], ddActive = -1;

  function buildCountries() {
    var g = {}, unknown = {};
    ITEMS.forEach(function (it) {
      if (!it.pais) return;
      var c = g[it.ck] || (g[it.ck] = { v: it.ck, code: it.iso, raws: [] });
      if (c.raws.indexOf(it.pais) < 0) c.raws.push(it.pais);
      if (!it.iso) unknown[it.pais] = 1;
    });
    COUNTRIES = Object.keys(g).map(function (k) {
      var c = g[k];
      c.label = countryLabel(c.raws[0], c.code);
      c.al = countryAliases(c.raws, c.code);
      return c;
    }).sort(function (a, b) { return a.label.localeCompare(b.label, pageLang()); });
    var u = Object.keys(unknown);
    if (u.length) console.warn('Mapa PV: países no reconocidos (se muestran tal cual están en la hoja y solo se buscan por ese nombre): ' + u.join(', '));
  }
  function renderSelect() {
    var c = country && COUNTRIES.filter(function (x) { return x.v === country; })[0];
    elSelVal.textContent = c ? c.label : '';
    elSelVal.hidden = !c;
    elSelText.hidden = !!c;
    elSelect.classList.toggle('is-set', !!c);
  }
  function renderOptions() {
    var q = norm(elQ.value), starts = [], has = [];
    if (!COUNTRIES.length) {
      ddList = [];
      elOpts.innerHTML = '<li class="pv-option pv-option--empty" aria-disabled="true">Cargando países…</li>';
      return highlight(-1);
    }
    COUNTRIES.forEach(function (c) {
      if (!q) { starts.push(c); return; }
      var s = false, h = false;
      c.al.forEach(function (a) { if (a.indexOf(q) === 0) s = true; else if (a.indexOf(q) > -1) h = true; });
      if (s) starts.push(c); else if (h) has.push(c);
    });
    ddList = (q ? [] : [{ v: '', label: elAll.textContent, all: true }]).concat(starts, has);
    elOpts.innerHTML = ddList.length ? ddList.map(function (c, i) {
      return '<li class="pv-option" role="option" id="pv-opt-' + i + '" data-i="' + i + '" aria-selected="' + (c.v === country) + '"' +
        (c.all ? '' : ' data-wg-notranslate="true"') + '>' + esc(c.label) + '</li>';
    }).join('') : '<li class="pv-option pv-option--empty" aria-disabled="true">No encontramos coincidencias</li>';
    highlight(q && ddList.length ? 0 : -1);
  }
  function highlight(i) {
    ddActive = i;
    [].forEach.call(elOpts.children, function (li, n) { li.classList.toggle('is-active', n === i); });
    if (i > -1 && elOpts.children[i]) {
      elQ.setAttribute('aria-activedescendant', 'pv-opt-' + i);
      elOpts.children[i].scrollIntoView({ block: 'nearest' });
    } else elQ.removeAttribute('aria-activedescendant');
  }
  function openDrop() {
    if (ddOpen) return;
    ddOpen = true;
    elDrop.hidden = false;
    elSelect.setAttribute('aria-expanded', 'true');
    elQ.value = '';
    renderOptions();
    if (!window.matchMedia('(pointer: coarse)').matches) elQ.focus(); // en celular no se abre el teclado solo
  }
  function closeDrop(focusBtn) {
    if (!ddOpen) return;
    ddOpen = false;
    elDrop.hidden = true;
    elSelect.setAttribute('aria-expanded', 'false');
    if (focusBtn) elSelect.focus();
  }
  function pick(i) {
    var c = ddList[i];
    if (!c) return;
    country = c.v;
    renderSelect();
    closeDrop(true);
    apply(true);
  }

  elSelect.addEventListener('click', function () { if (ddOpen) closeDrop(false); else openDrop(); });
  elQ.addEventListener('input', renderOptions);
  elQ.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight(Math.min(ddActive + 1, ddList.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(Math.max(ddActive - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (ddActive > -1) pick(ddActive); }
    else if (e.key === 'Escape') { e.preventDefault(); closeDrop(true); }
  });
  elOpts.addEventListener('mousedown', function (e) { e.preventDefault(); }); // el campo no pierde el foco antes de elegir
  elOpts.addEventListener('click', function (e) {
    var li = e.target.closest('.pv-option');
    if (li && li.hasAttribute('data-i')) pick(+li.getAttribute('data-i'));
  });
  elSelect.parentNode.addEventListener('focusout', function (e) { // al salir con Tab se cierra
    if (ddOpen && e.relatedTarget && !this.contains(e.relatedTarget)) closeDrop(false);
  });
  document.addEventListener('click', function (e) { // clic afuera
    if (ddOpen && !elSelect.parentNode.contains(e.target)) closeDrop(false);
  });

  /* ---------- ocultar / mostrar el panel lateral ---------- */
  var T_TOGGLE = { es: ['Ocultar lista', 'Ver lista'], en: ['Hide list', 'Show list'], pt: ['Ocultar lista', 'Ver lista'], fr: ['Masquer la liste', 'Afficher la liste'], de: ['Liste ausblenden', 'Liste anzeigen'], it: ['Nascondi elenco', 'Mostra elenco'] };
  var elToggleText = document.createElement('span'); elToggleText.className = 'pv-toggle-text'; elToggleText.setAttribute('data-wg-notranslate', 'true'); elToggle.appendChild(elToggleText);
  function toggleLabel() { var t = T_TOGGLE[pageLang()] || T_TOGGLE.en; return root.classList.contains('is-collapsed') ? t[1] : t[0]; }
  elToggleText.textContent = toggleLabel();
  function setCollapsed(c) {
    closeDrop(false);
    root.classList.toggle('is-collapsed', c);
    elToggle.setAttribute('aria-expanded', c ? 'false' : 'true');
    elToggle.setAttribute('aria-label', toggleLabel());
    elToggleText.textContent = toggleLabel();
  }
  elToggle.addEventListener('click', function () { setCollapsed(!root.classList.contains('is-collapsed')); });

  /* ---------- si cambia el idioma de la página (Weglot) ---------- */
  var lastLang = pageLang();
  function onLang() {
    var l = pageLang();
    if (l === lastLang) return;
    lastLang = l;
    elToggle.setAttribute('aria-label', toggleLabel());
    elToggleText.textContent = toggleLabel();
    if (!ITEMS.length) return;
    buildCountries();
    renderSelect();
    if (ddOpen) renderOptions();
    if (userPos) apply(false); // las distancias se escriben según el idioma
  }
  function hookWeglot() {
    try { Weglot.on('languageChanged', onLang); Weglot.on('initialized', onLang); } catch (e) { return false; }
    onLang();
    return true;
  }
  if (!(window.Weglot && hookWeglot())) { // Weglot puede cargar después de este script: se lo espera hasta 20 s
    var tries = 0, iv = setInterval(function () { if ((window.Weglot && hookWeglot()) || ++tries > 50) clearInterval(iv); }, 400);
  }
  if (window.MutationObserver) new MutationObserver(onLang).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });

  locate();
  load();
})();
