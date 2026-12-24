// App shell: wires search, location, units, the graph and the radar map together.

import { Dataset } from './data.js';
import { Graph, MIN_T, MODEL_COLORS, THEME, setPalette } from './graph.js';
import {
  headerPane, axisPane, tempPane, OPTIONAL_PANES, DEFAULT_PANES,
} from './panes.js';
import { MODELS, geocode, reverseGeocode, onActivity, usageToday, quotaBlocks } from './api.js';
import { defaultUnits, makeConverters, UNIT_OPTIONS, UNIT_NAMES, fmt, compass } from './units.js';
import { loadSettings, saveSettings, idbClear } from './store.js';
import { drawIcon, describe, onIconsReady, setIconsDark } from './icons.js';
import { DAY, HOUR, formatTime } from './tz.js';
import { RadarMap } from './map.js';

const $ = (id) => document.getElementById(id);

const settings = loadSettings({
  units: defaultUnits(),
  panes: DEFAULT_PANES,
  model: 'best_match',
  models: false,
  uncertainty: true,
  feels: true,
  dew: false,
  climate: false,
  icons: true,
  loc: null,
  mru: [],
  mapOpen: false,
  theme: 'auto', // auto (follow the device) | light | dark
  touchResize: false, // dragging graph borders by touch: too easy to do by accident
});
// v2: the ensemble band replaced the multi-model lines as the default, and "feels like"
// moved into the temperature graph.
if ((settings.version || 1) < 2) {
  Object.assign(settings, { models: false, uncertainty: true, feels: true, version: 2 });
  delete settings.panes.feels;
  saveSettings(settings);
}

// index.html sets data-theme the same way before first paint.
const deviceDark = window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const dark = settings.theme === 'dark' || (settings.theme !== 'light' && deviceDark.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]').content = dark ? '#1b2c3f' : '#284766';
  for (const b of document.querySelectorAll('[data-theme-set]')) {
    const on = b.dataset.themeSet === (dark ? 'dark' : 'light');
    b.classList.toggle('selected', on);
    b.setAttribute('aria-pressed', on);
  }
  setPalette(dark);
  setIconsDark(dark);
}
applyTheme();

let U = makeConverters(settings.units);
let ds = null;
let map = null;

const save = () => saveSettings(settings);

function toast(msg, ms = 4000) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}

// ---- graph -------------------------------------------------------------------------------

// Graph order: the user's order, with any graphs it doesn't mention (added since) placed
// after the graph they follow by default.
function orderedPanes() {
  const all = OPTIONAL_PANES.map((x) => x.pane);
  const byId = new Map(all.map((p) => [p.id, p]));
  const out = [];
  for (const id of settings.paneOrder || []) if (byId.has(id)) { out.push(byId.get(id)); byId.delete(id); }
  all.forEach((p, i) => {
    if (byId.has(p.id)) out.splice(i ? out.indexOf(all[i - 1]) + 1 : 0, 0, p);
  });
  return out;
}

function activePanes() {
  const list = [headerPane];
  for (const pane of orderedPanes()) if (pane === tempPane || settings.panes[pane.id]) list.push(pane);
  list.push(axisPane);
  return list;
}

function movePane(id, dir) {
  const order = orderedPanes().map((p) => p.id);
  // Move past hidden graphs too, so one click always moves it visibly.
  const visible = (pid) => pid === 'temp' || settings.panes[pid];
  let i = order.indexOf(id), j = i;
  do { j += dir; } while (j >= 0 && j < order.length && !visible(order[j]));
  if (j < 0 || j >= order.length) return;
  order.splice(i, 1);
  order.splice(j, 0, id);
  settings.paneOrder = order;
  save();
  graph.requestDraw();
}

function neededGroups() {
  const g = new Set();
  for (const p of activePanes()) for (const x of p.dailyGroups || []) g.add(x);
  return [...g];
}

let ensureTimer = 0;
let saveTimer = 0;
const graph = new Graph($('graph'), {
  getPanes: activePanes,
  getHeight: (p) => (settings.paneHeights && settings.paneHeights[p.id]) || p.height,
  onResizePane: (id, h) => {
    settings.paneHeights = { ...(settings.paneHeights || {}), [id]: h };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 300);
  },
  canTouchResize: () => settings.touchResize,
  getContext: () => ({
    U, settings,
    cmpModels: settings.models ? MODELS.map((m) => m.id).filter((id) => id !== settings.model) : [],
  }),
  onViewChange: (view, mode) => {
    clearTimeout(ensureTimer);
    ensureTimer = setTimeout(() => { if (ds) ds.ensure(view.t0, view.t1, mode, neededGroups()); }, 120);
    updateNavState();
  },
});

// ---- zoom presets & decade bar -----------------------------------------------------------

function forecastSpan() {
  const w = graph.W || window.innerWidth;
  return Math.max(2.5, Math.min(8, w / 120)) * DAY;
}

const PRESETS = [
  { id: 'forecast', label: 'Forecast', view: () => { const s = forecastSpan(); const n = Date.now(); return [n - s * 0.18, n + s * 0.82]; } },
  { id: '2w', label: '2 weeks', view: () => { const n = Date.now(); return [n - 3 * DAY, n + 14 * DAY]; } },
  { id: 'quarter', label: 'Quarter', view: () => { const n = Date.now(); return [n - 76 * DAY, n + 16 * DAY]; } },
  { id: 'year', label: 'Year', view: () => { const n = Date.now(); return [n - 350 * DAY, n + 16 * DAY]; } },
  { id: 'decade', label: 'Decade', view: () => { const n = Date.now(); return [n - 3650 * DAY, n + 60 * DAY]; } },
  { id: 'all', label: 'All', view: () => [MIN_T, Date.now() + 60 * DAY] },
];

function buildZoomBar() {
  const bar = $('zoomBar');
  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p.label;
    b.dataset.id = p.id;
    b.onclick = () => { const [a, c] = p.view(); graph.animateTo(a, c); };
    bar.appendChild(b);
  }
  const now = document.createElement('button');
  now.type = 'button';
  now.className = 'now-btn';
  now.textContent = 'Now';
  now.title = 'Centre on the current time, keeping the zoom';
  now.onclick = () => {
    const span = graph.view.t1 - graph.view.t0;
    const n = Date.now();
    graph.animateTo(n - span * 0.3, n + span * 0.7);
  };
  bar.appendChild(now);
}

function buildDecades() {
  const box = $('decades');
  const last = Math.floor(new Date().getFullYear() / 10) * 10;
  for (let d = 1940; d <= last; d += 10) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = `${d}s`;
    b.dataset.decade = d;
    b.onclick = () => {
      const a = Date.UTC(d, 0, 1), c = Math.min(Date.UTC(d + 10, 0, 1), Date.now() + 60 * DAY);
      graph.animateTo(a, c, 600);
    };
    box.appendChild(b);
  }
  $('prev').onclick = () => { const s = graph.view.t1 - graph.view.t0; graph.animateTo(graph.view.t0 - s * 0.8, graph.view.t1 - s * 0.8, 300); };
  $('next').onclick = () => { const s = graph.view.t1 - graph.view.t0; graph.animateTo(graph.view.t0 + s * 0.8, graph.view.t1 + s * 0.8, 300); };
}

function updateNavState() {
  const { t0, t1 } = graph.view;
  for (const b of $('decades').children) {
    const d = +b.dataset.decade;
    const a = Date.UTC(d, 0, 1), c = Date.UTC(d + 10, 0, 1);
    b.classList.toggle('in-view', t1 > a && t0 < c);
  }
  const span = t1 - t0;
  for (const b of $('zoomBar').children) {
    const p = PRESETS.find((x) => x.id === b.dataset.id);
    if (!p) continue;
    const [a, c] = p.view();
    b.classList.toggle('active', Math.abs((c - a) - span) / span < 0.08 && Math.abs(a - t0) < span * 0.08);
  }
}

// ---- current conditions -----------------------------------------------------------------

function updateNow() {
  const c = ds && ds.current;
  const icon = $('nowIcon');
  const ctx = icon.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = icon.clientWidth || 42, h = icon.clientHeight || 45;
  icon.width = w * dpr; icon.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!c) {
    $('nowTemp').textContent = '–'; $('nowDesc').textContent = ''; $('nowTime').textContent = '';
    return;
  }
  drawIcon(ctx, c.weather_code, !!c.is_day, w / 2, h / 2, h, c.cloud_cover, { background: true });
  $('nowTemp').textContent = fmt(U.temperature, c.temperature_2m);
  $('nowDesc').textContent = describe(c.weather_code);
  const wind = `${fmt(U.wind, c.wind_speed_10m)} ${compass(c.wind_direction_10m)}`;
  $('nowTime').textContent = `Feels ${fmt(U.temperature, c.apparent_temperature)} · ${wind} · ${formatTime(ds.zone, c.time)}`;
  $('nowBox').title = `Model analysis for ${formatTime(ds.zone, c.time)} local time (${ds.zone.name})`;
}

function updatePlace() {
  const loc = settings.loc;
  $('placeName').textContent = loc ? loc.name : '—';
  $('placeRegion').textContent = loc ? [loc.region, ds && ds.elevation != null ? `${Math.round(ds.elevation)} m` : ''].filter(Boolean).join(' · ') : '';
  document.title = loc ? `${loc.name} — Thor weather` : 'Thor — weather graphs';
  renderMru();
}

// ---- location ----------------------------------------------------------------------------

function sameLoc(a, b) { return a && b && Math.abs(a.lat - b.lat) < 0.01 && Math.abs(a.lon - b.lon) < 0.01; }

function setLocation(loc, { recenterMap = true } = {}) {
  settings.loc = { name: loc.name, region: loc.region || '', lat: loc.lat, lon: loc.lon, country: loc.country || '' };
  settings.mru = [settings.loc, ...settings.mru.filter((m) => !sameLoc(m, loc))].slice(0, 8);
  save();
  history.replaceState(null, '', `#${loc.lat.toFixed(3)},${loc.lon.toFixed(3)}`);
  if (ds) ds.destroy();
  ds = new Dataset({ ...settings.loc }, settings.model);
  ds.addEventListener('change', (e) => {
    if (e.detail === 'retry') ds.ensure(graph.view.t0, graph.view.t1, graph.mode, neededGroups());
    if (e.detail === 'forecast') {
      updateNow(); updatePlace();
      if (map) map.formatTime = (t) => formatTime(ds.zone, t);
    }
    graph.requestDraw();
  });
  graph.setDataset(ds);
  updateNow();
  updatePlace();
  ds.loadForecast().catch((e) => toast(`Couldn't load the forecast: ${e.message}`));
  if (settings.models || settings.uncertainty) ds.loadComparison();
  ds.ensureClimate().catch(() => {});
  if (settings.uncertainty) ds.loadEnsemble();
  ds.ensure(graph.view.t0, graph.view.t1, graph.mode, neededGroups());
  if (map) map.setLocation(loc, { recenter: recenterMap });
}

function renderMru() {
  const box = $('mru');
  box.replaceChildren();
  for (const m of settings.mru) {
    const a = document.createElement('a');
    a.href = `#${m.lat.toFixed(3)},${m.lon.toFixed(3)}`;
    a.textContent = m.name;
    a.title = [m.name, m.region].filter(Boolean).join(', ');
    if (sameLoc(m, settings.loc)) a.className = 'current';
    a.onclick = (e) => { e.preventDefault(); setLocation(m); };
    box.appendChild(a);
  }
}

async function doSearch(q) {
  const box = $('results');
  box.replaceChildren();
  box.hidden = false;
  const wait = document.createElement('div');
  wait.className = 'empty';
  wait.textContent = 'Searching…';
  box.appendChild(wait);
  let results = [];
  try {
    // Plain coordinates are accepted too: "51.75, -1.26"
    const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (m) {
      const lat = +m[1], lon = +m[2];
      const r = await reverseGeocode(lat, lon);
      results = [{ ...r, lat, lon }];
    } else {
      results = await geocode(q);
    }
  } catch (e) {
    wait.textContent = `Search failed: ${e.message}`;
    return;
  }
  box.replaceChildren();
  if (!results.length) {
    const d = document.createElement('div');
    d.className = 'empty';
    d.textContent = 'No places found.';
    box.appendChild(d);
    return;
  }
  for (const r of results) {
    const b = document.createElement('button');
    b.type = 'button';
    const name = document.createElement('b');
    name.textContent = r.name;
    const sm = document.createElement('small');
    sm.textContent = r.region ? ` ${r.region}` : '';
    b.append(name, sm);
    b.onclick = () => { box.hidden = true; $('q').value = ''; $('q').blur(); setLocation(r); };
    box.appendChild(b);
  }
  box.querySelector('button').focus();
}

function geolocate() {
  if (!navigator.geolocation) { toast('Location is not available in this browser.'); return; }
  toast('Finding your location…', 8000);
  navigator.geolocation.getCurrentPosition(async (p) => {
    const lat = p.coords.latitude, lon = p.coords.longitude;
    const r = await reverseGeocode(lat, lon);
    $('toast').hidden = true;
    setLocation({ ...r, lat, lon });
  }, (err) => toast(`Couldn't get your location: ${err.message}`), { timeout: 15000, maximumAge: 600000 });
}

async function pickOnMap(lat, lon) {
  const r = await reverseGeocode(lat, lon);
  setLocation({ ...r, lat, lon }, { recenterMap: false });
}

// ---- units & graphs menu ----------------------------------------------------------------

function applyUnits() {
  U = makeConverters(settings.units);
  for (const b of document.querySelectorAll('[data-unit]')) b.classList.toggle('selected', b.dataset.unit === settings.units[b.dataset.kind]);
  save();
  updateNow();
  graph.requestDraw();
}

function setTheme() { applyTheme(); updateNow(); graph.requestDraw(); if (!$('graphsMenu').hidden) buildMenu(); }
deviceDark.addEventListener('change', setTheme);

function buildMenu() {
  const m = $('graphsMenu');
  m.replaceChildren();
  const h = (text) => { const e = document.createElement('h4'); e.textContent = text; m.appendChild(e); };
  const check = (label, get, set, extra) => {
    const l = document.createElement('label');
    l.className = 'check';
    const i = document.createElement('input');
    i.type = 'checkbox';
    i.checked = get();
    i.onchange = () => {
      set(i.checked); save(); graph.requestDraw();
      if (ds) {
        if ((settings.models || settings.uncertainty) && !ds.cmp) ds.loadComparison();
        if (settings.uncertainty && !ds.ens) ds.loadEnsemble();
        ds.ensure(graph.view.t0, graph.view.t1, graph.mode, neededGroups());
      }
    };
    l.append(i, document.createTextNode(label));
    if (extra) l.appendChild(extra);
    m.appendChild(l);
  };
  const themeRow = document.createElement('label');
  themeRow.className = 'unit-row';
  const themeSel = document.createElement('select');
  for (const [v, text] of [['auto', 'Match device'], ['light', 'Light'], ['dark', 'Dark']]) themeSel.add(new Option(text, v, false, settings.theme === v));
  themeSel.onchange = () => { settings.theme = themeSel.value; save(); setTheme(); };
  themeRow.append('Theme', themeSel);
  m.appendChild(themeRow);
  h('Graphs');
  const tip = document.createElement('p');
  tip.className = 'note';
  const touch = window.matchMedia('(any-pointer: coarse)').matches;
  tip.textContent = touch
    ? 'Use the arrows to reorder. With resizing on, drag the line under a graph to resize it.'
    : 'Drag the line under a graph to resize it; use the arrows to reorder.';
  m.appendChild(tip);
  if (touch) check('Resize graphs by touch', () => settings.touchResize, (v) => { settings.touchResize = v; });
  for (const pane of orderedPanes()) {
    const { name, fixed } = OPTIONAL_PANES.find((x) => x.pane === pane);
    const row = document.createElement('div');
    row.className = 'pane-row';
    const l = document.createElement('label');
    l.className = 'check';
    const i = document.createElement('input');
    i.type = 'checkbox';
    i.checked = fixed || !!settings.panes[pane.id];
    i.disabled = !!fixed;
    i.onchange = () => {
      settings.panes[pane.id] = i.checked; save(); graph.requestDraw();
      if (ds) ds.ensure(graph.view.t0, graph.view.t1, graph.mode, neededGroups());
    };
    l.append(i, document.createTextNode(name));
    const arrows = document.createElement('span');
    arrows.className = 'pane-arrows';
    for (const [txt, dir, title] of [['▲', -1, 'Move up'], ['▼', 1, 'Move down']]) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn small'; b.textContent = txt; b.title = title;
      b.setAttribute('aria-label', `${title}: ${name}`);
      b.onclick = () => { movePane(pane.id, dir); buildMenu(); };
      arrows.appendChild(b);
    }
    row.append(l, arrows);
    m.appendChild(row);
  }
  const reset = document.createElement('button');
  reset.type = 'button'; reset.className = 'btn small'; reset.textContent = 'Reset to default layout';
  reset.onclick = () => {
    Object.assign(settings, { panes: { ...DEFAULT_PANES }, paneOrder: null, paneHeights: {}, dew: false, climate: false });
    save(); graph.requestDraw(); buildMenu();
    if (ds) ds.ensure(graph.view.t0, graph.view.t1, graph.mode, neededGroups());
  };
  m.appendChild(reset);
  h('Temperature graph');
  check('Forecast uncertainty (all models)', () => settings.uncertainty, (v) => { settings.uncertainty = v; });
  check('Other forecast models', () => settings.models, (v) => { settings.models = v; });
  check('Feels like', () => settings.feels, (v) => { settings.feels = v; });
  check('Dew point', () => settings.dew, (v) => { settings.dew = v; });
  check('Climate bands', () => settings.climate, (v) => { settings.climate = v; });
  check('Weather icons', () => settings.icons, (v) => { settings.icons = v; });

  h('Key');
  const lg = document.createElement('div');
  lg.className = 'legend';
  const key = (color, text, dash) => {
    const i = document.createElement('i');
    i.style.borderTopColor = color;
    if (dash) i.style.borderTopStyle = 'dashed';
    const s = document.createElement('span');
    s.textContent = text;
    lg.append(i, s);
  };
  key(THEME.past, 'Past (ERA5 reanalysis / model analysis)');
  key(THEME.fc, 'Selected forecast');
  if (settings.uncertainty) key(THEME.fcBand, 'Likely range: 5 ensembles + 7 models pooled, 10–90% and 25–75%');
  if (settings.models) for (const mm of MODELS) if (mm.id !== settings.model) key(MODEL_COLORS[mm.id], mm.name);
  key(THEME.feels, 'Feels like', true);
  key(THEME.dew, 'Dew point', true);
  key(THEME.climInner, 'Average daily range');
  key(THEME.climOuter, 'Typical range (10th–90th percentile)');
  key(THEME.now, 'Now');
  m.appendChild(lg);

  h('Units');
  for (const [kind, opts] of Object.entries(UNIT_OPTIONS)) {
    const row = document.createElement('div');
    row.className = 'unit-row';
    const lab = document.createElement('span');
    lab.textContent = UNIT_NAMES[kind];
    const sel = document.createElement('select');
    for (const [v, text] of opts) {
      const o = document.createElement('option');
      o.value = v; o.textContent = text;
      if (settings.units[kind] === v) o.selected = true;
      sel.appendChild(o);
    }
    sel.onchange = () => { settings.units[kind] = sel.value; applyUnits(); };
    row.append(lab, sel);
    m.appendChild(row);
  }
  h('Data');
  const note = document.createElement('p');
  note.className = 'note';
  const C = ds && ds.climate;
  note.textContent = `Forecasts and history from Open-Meteo. Climate bands from ${C ? `${C.years[0]}–${C.years[1]} (${C.nYears} years)` : 'the years since 2010 (still loading)'} of ERA5 reanalysis. Old data is cached on this device. Open-Meteo usage from this browser today: about ${Math.round(usageToday())} of the free 10,000 calls.`;
  m.appendChild(note);
  const clear = document.createElement('button');
  clear.className = 'btn small';
  clear.type = 'button';
  clear.textContent = 'Clear cached data';
  clear.onclick = async () => { await idbClear(); toast('Cache cleared.'); if (settings.loc) setLocation(settings.loc); };
  m.appendChild(clear);
}

function toggleMenu(show) {
  const m = $('graphsMenu');
  const btn = $('graphsBtn');
  show = show ?? m.hidden;
  if (show) {
    buildMenu();
    m.hidden = false;
    const r = btn.getBoundingClientRect();
    const w = Math.min(290, window.innerWidth - 16);
    m.style.width = `${w}px`;
    m.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
    m.style.top = `${r.bottom + 4}px`;
  } else m.hidden = true;
}

// ---- map ----------------------------------------------------------------------------------

function setMapOpen(open) {
  settings.mapOpen = open;
  save();
  document.body.classList.toggle('map-hidden', !open);
  $('mapToggle').classList.toggle('active', open);
  if (open && !map) {
    map = new RadarMap($('map'), $('radarBar'), { onPick: pickOnMap });
    if (ds) map.formatTime = (t) => formatTime(ds.zone, t);
    if (settings.loc) map.setLocation(settings.loc);
  } else if (open && map) setTimeout(() => map.invalidate(), 50);
}

// ---- boot --------------------------------------------------------------------------------

function parseHash() {
  const m = location.hash.match(/^#(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  return m ? { lat: +m[1], lon: +m[2] } : null;
}

async function boot() {
  buildZoomBar();
  buildDecades();
  const sel = $('model');
  for (const mm of MODELS) {
    const o = document.createElement('option');
    o.value = mm.id; o.textContent = mm.name;
    sel.appendChild(o);
  }
  sel.value = settings.model;
  sel.onchange = async () => {
    settings.model = sel.value;
    save();
    if (ds) {
      try { await ds.setModel(settings.model); } catch (e) { toast(`Couldn't load ${sel.value}: ${e.message}`); }
    }
    graph.requestDraw();
  };
  $('search').onsubmit = (e) => { e.preventDefault(); const q = $('q').value.trim(); if (q) doSearch(q); };
  $('geo').onclick = geolocate;
  document.addEventListener('pointerdown', (e) => {
    if (!$('results').contains(e.target) && e.target !== $('q')) $('results').hidden = true;
    if (!$('graphsMenu').contains(e.target) && e.target !== $('graphsBtn')) toggleMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { $('results').hidden = true; toggleMenu(false); }
  });
  $('graphsBtn').onclick = () => toggleMenu();
  for (const b of document.querySelectorAll('[data-theme-set]')) {
    b.onclick = () => { settings.theme = b.dataset.themeSet; save(); setTheme(); };
  }
  for (const b of document.querySelectorAll('[data-unit]')) {
    b.onclick = () => { settings.units[b.dataset.kind] = b.dataset.unit; applyUnits(); };
  }
  $('mapToggle').onclick = () => setMapOpen(!settings.mapOpen);
  setMapOpen(settings.mapOpen);
  applyUnits();

  graph.quotaBlocks = quotaBlocks;
  onActivity(() => graph.updateStatus());
  onIconsReady(() => { graph.requestDraw(); updateNow(); });

  const [a, c] = PRESETS[0].view();
  graph.setView(a, c);

  const fromHash = parseHash();
  if (fromHash && !sameLoc(fromHash, settings.loc)) {
    const known = settings.mru.find((m) => sameLoc(m, fromHash));
    setLocation(known || { ...(await reverseGeocode(fromHash.lat, fromHash.lon)), ...fromHash });
  } else if (settings.loc) {
    setLocation(settings.loc);
  } else {
    setLocation({ name: 'London', region: 'England, United Kingdom', lat: 51.5085, lon: -0.1257, country: 'GB' });
    toast('Search for a place, or tap ⌖ to use your location.', 6000);
  }

  window.addEventListener('hashchange', () => {
    const h = parseHash();
    if (h && !sameLoc(h, settings.loc)) pickOnMap(h.lat, h.lon);
  });

  // Keep the forecast fresh while the page is open.
  const refresh = () => {
    if (!ds || document.hidden) return;
    if (!ds.fcFetchedAt || Date.now() - ds.fcFetchedAt > 30 * 60e3) {
      ds.loadForecast().then(() => {
        if (settings.models || settings.uncertainty) ds.loadComparison();
        if (settings.uncertainty) ds.loadEnsemble();
      }).catch(() => {});
    }
    graph.requestDraw();
  };
  setInterval(refresh, 5 * 60e3);
  document.addEventListener('visibilitychange', refresh);

  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !['localhost', '127.0.0.1'].includes(location.hostname)) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW registration failed', e));
  }
}

boot();
// Exposed for debugging from the console.
window.thor = { get ds() { return ds; }, get map() { return map; }, graph, settings };
void HOUR;
