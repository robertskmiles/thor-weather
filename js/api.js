// Network layer: Open-Meteo (forecast, archive, geocoding), Nominatim reverse geocoding.
// Open-Meteo's free tier is metered by "weight": days/14 × variables/10 per call, with a
// 600/minute cap. Requests pass through a weight budget so a cold start (which pulls
// decades of history for the climate bands) spreads itself out instead of getting 429s.

import { idbGet, idbPut } from './store.js';

const BUDGET_PER_MIN = 560;
const MAX_INFLIGHT = 4;
const spent = []; // { at, w }
const queue = []; // { w, prio, seq, resolve }
let seq = 0, inflight = 0, pumpTimer = 0;
const activityListeners = new Set();
export const onActivity = (fn) => activityListeners.add(fn);
const notify = () => { for (const fn of activityListeners) fn(inflight + queue.length); };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Priority scheduler: lower prio numbers go first; a request waits until its weight fits
// in the rolling one-minute budget.
function pump() {
  clearTimeout(pumpTimer);
  while (queue.length && inflight < MAX_INFLIGHT) {
    queue.sort((a, b) => a.prio - b.prio || a.seq - b.seq);
    const now = Date.now();
    while (spent.length && now - spent[0].at > 60e3) spent.shift();
    const total = spent.reduce((a, x) => a + x.w, 0);
    const job = queue[0];
    if (total > 0 && total + job.w > BUDGET_PER_MIN) {
      pumpTimer = setTimeout(pump, Math.max(250, 60e3 - (now - spent[0].at) + 50));
      break;
    }
    queue.shift();
    spent.push({ at: now, w: job.w });
    recordUsage(job.w);
    inflight++;
    job.resolve();
  }
  notify();
}

// Rough count of weighted calls made from this browser today (Open-Meteo's free tier
// allows 10,000/day), shown in the Graphs menu.
const USAGE_KEY = 'thor.usage';
function todayKey() { return new Date().toISOString().slice(0, 10); }
function recordUsage(w) {
  try {
    const u = JSON.parse(localStorage.getItem(USAGE_KEY) || '{}');
    const k = todayKey();
    const out = { day: k, w: (u.day === k ? u.w : 0) + w };
    localStorage.setItem(USAGE_KEY, JSON.stringify(out));
  } catch { /* storage unavailable */ }
}
export function usageToday() {
  try {
    const u = JSON.parse(localStorage.getItem(USAGE_KEY) || '{}');
    return u.day === todayKey() ? u.w : 0;
  } catch { return 0; }
}

function acquire(w, prio) {
  return new Promise((resolve) => { queue.push({ w, prio, seq: seq++, resolve }); pump(); });
}
function release() { inflight--; pump(); }

export function weightOf(nDays, nVars) {
  return Math.max(1, nDays / 14) * Math.max(1, nVars / 10);
}

// When Open-Meteo says a limit is exhausted, stop calling that server until it resets
// rather than retrying into the wall.
export class QuotaError extends Error {
  constructor(msg, resumeAt) { super(msg); this.resumeAt = resumeAt; }
}
const blockedUntil = new Map(); // host -> { at, reason }
export function quotaBlocks() {
  const now = Date.now();
  return [...blockedUntil.entries()].filter(([, b]) => b.at > now).map(([host, b]) => ({ host, ...b }));
}

function resumeTime(reason) {
  const now = new Date();
  if (/daily/i.test(reason)) return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 2);
  if (/hourly/i.test(reason)) return (Math.floor(now / 3600e3) + 1) * 3600e3 + 60e3;
  return now.getTime() + 65e3;
}

async function fetchJSON(url, weight = 1, prio = 0) {
  const host = new URL(url).host;
  for (let attempt = 0; ; attempt++) {
    const b = blockedUntil.get(host);
    if (b && b.at > Date.now()) {
      // Short (per-minute) blocks are waited out; hourly/daily ones fail fast.
      if (b.at - Date.now() > 90e3) throw new QuotaError(b.reason, b.at);
      await sleep(b.at - Date.now());
    }
    await acquire(weight, prio);
    let r, body;
    try {
      r = await fetch(url);
      body = await r.json().catch(() => null);
    } finally {
      release();
    }
    if (r.status === 429) {
      const reason = (body && body.reason) || 'Rate limit reached';
      const at = resumeTime(reason);
      blockedUntil.set(host, { at, reason });
      notify();
      if (at - Date.now() > 90e3 || attempt >= 3) throw new QuotaError(reason, at);
      continue;
    }
    if (!r.ok || !body || body.error) throw new Error((body && body.reason) || `HTTP ${r.status}`);
    return body;
  }
}

// Cache wrapper: fresh hit -> cached; miss -> fetch and store; fetch failure -> stale hit.
// `transform` turns the raw JSON into what is stored (typed arrays clone compactly).
export async function cachedFetch(key, ttlMs, url, weight, transform = (x) => x, prio = 0) {
  const hit = await idbGet(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  try {
    const data = transform(await fetchJSON(url, weight, prio));
    idbPut(key, { at: Date.now(), data });
    return data;
  } catch (e) {
    if (hit) {
      console.warn('Using stale cache for', key, e);
      return hit.data;
    }
    throw e;
  }
}

const OM = 'https://api.open-meteo.com/v1/forecast';
const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';
const GEO = 'https://geocoding-api.open-meteo.com/v1/search';

export const FC_VARS = [
  'temperature_2m', 'dew_point_2m', 'apparent_temperature', 'relative_humidity_2m',
  'precipitation_probability', 'precipitation', 'rain', 'showers', 'snowfall', 'weather_code',
  'cloud_cover', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'pressure_msl',
  'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'uv_index', 'visibility', 'is_day',
  'snow_depth',
];
export const CMP_VARS = ['temperature_2m', 'precipitation_probability', 'precipitation', 'wind_speed_10m', 'cloud_cover'];
export const ARCHIVE_HOURLY_VARS = [
  'temperature_2m', 'dew_point_2m', 'apparent_temperature', 'relative_humidity_2m',
  'precipitation', 'rain', 'snowfall', 'weather_code', 'cloud_cover', 'cloud_cover_low',
  'cloud_cover_mid', 'cloud_cover_high', 'pressure_msl', 'wind_speed_10m', 'wind_direction_10m',
  'wind_gusts_10m', 'snow_depth', 'is_day',
];
// Daily history is fetched per variable group, so long views only pay for what they show.
export const DAILY_GROUPS = {
  t: ['temperature_2m_max', 'temperature_2m_min'],
  p: ['precipitation_sum', 'snowfall_sum'],
  c: ['cloud_cover_mean'],
  w: ['wind_speed_10m_max', 'wind_direction_10m_dominant'],
  o: ['pressure_msl_mean', 'relative_humidity_2m_mean'],
};
export const DAILY_VAR_GROUP = {};
for (const [g, vars] of Object.entries(DAILY_GROUPS)) for (const v of vars) DAILY_VAR_GROUP[v] = g;
const CURRENT_VARS = [
  'temperature_2m', 'apparent_temperature', 'relative_humidity_2m', 'weather_code', 'is_day',
  'cloud_cover', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'precipitation',
];

export const MODELS = [
  { id: 'best_match', name: 'Best match', short: 'Best' },
  { id: 'ecmwf_ifs025', name: 'ECMWF IFS', short: 'ECMWF' },
  { id: 'gfs_seamless', name: 'NOAA GFS', short: 'GFS' },
  { id: 'icon_seamless', name: 'DWD ICON', short: 'ICON' },
  { id: 'ukmo_seamless', name: 'Met Office UKMO', short: 'UKMO' },
  { id: 'meteofrance_seamless', name: 'Météo-France', short: 'MF' },
  { id: 'gem_seamless', name: 'Canada GEM', short: 'GEM' },
  { id: 'jma_seamless', name: 'JMA', short: 'JMA' },
];

// Convert an Open-Meteo time-series block into { t: Float64Array(ms), v: {name: Float32Array} }.
// Nulls become NaN. `suffix` strips a per-model suffix from variable names.
export function toChunk(block, names, suffix = '') {
  const n = block.time.length;
  const t = new Float64Array(n);
  for (let i = 0; i < n; i++) t[i] = block.time[i] * 1000;
  const v = {};
  for (const name of names) {
    const src = block[name + suffix];
    if (!src) continue;
    const arr = new Float32Array(n);
    let any = false;
    for (let i = 0; i < n; i++) {
      const x = src[i];
      if (x == null) arr[i] = NaN; else { arr[i] = x; any = true; }
    }
    if (any) v[name] = arr;
  }
  return { t, v };
}

const r2 = (x) => Math.round(x * 100) / 100;
const locKey = (loc) => `${r2(loc.lat)},${r2(loc.lon)}`;

export async function fetchForecast(loc, model = 'best_match') {
  const pastDays = 14, fcDays = 16;
  const url = `${OM}?latitude=${r2(loc.lat)}&longitude=${r2(loc.lon)}`
    + `&hourly=${FC_VARS.join(',')}&current=${CURRENT_VARS.join(',')}`
    + `&models=${model}&past_days=${pastDays}&forecast_days=${fcDays}`
    + '&timeformat=unixtime&timezone=auto&wind_speed_unit=kmh';
  const w = weightOf(pastDays + fcDays, FC_VARS.length + CURRENT_VARS.length);
  return cachedFetch(`fc:${locKey(loc)}:${model}`, 20 * 60e3, url, w, (j) => ({
    timezone: j.timezone, elevation: j.elevation, utcOffset: j.utc_offset_seconds,
    current: j.current ? { ...j.current, time: j.current.time * 1000 } : null,
    chunk: toChunk(j.hourly, FC_VARS),
    fetchedAt: Date.now(),
  }));
}

export async function fetchComparison(loc) {
  const ids = MODELS.map((m) => m.id);
  const url = `${OM}?latitude=${r2(loc.lat)}&longitude=${r2(loc.lon)}`
    + `&hourly=${CMP_VARS.join(',')}&models=${ids.join(',')}&past_days=1&forecast_days=16`
    + '&timeformat=unixtime&timezone=auto';
  const w = weightOf(17, CMP_VARS.length * ids.length);
  return cachedFetch(`cmp:${locKey(loc)}`, 30 * 60e3, url, w, (j) => {
    const out = {};
    for (const id of ids) {
      const c = toChunk(j.hourly, CMP_VARS, `_${id}`);
      // Trim trailing hours where this model has run out of horizon.
      const tv = c.v.temperature_2m;
      if (!tv) continue;
      let last = tv.length - 1;
      while (last >= 0 && Number.isNaN(tv[last])) last--;
      if (last < 0) continue;
      c.t = c.t.slice(0, last + 1);
      for (const k of Object.keys(c.v)) c.v[k] = c.v[k].slice(0, last + 1);
      out[id] = c;
    }
    return out;
  });
}

const ymd = (d) => d.toISOString().slice(0, 10);

// One calendar year (UTC) of hourly reanalysis.
export async function fetchHourlyYear(loc, year) {
  const now = new Date();
  const thisYear = now.getUTCFullYear();
  const start = `${year}-01-01`;
  const end = year >= thisYear ? ymd(now) : `${year}-12-31`;
  const url = `${ARCHIVE}?latitude=${r2(loc.lat)}&longitude=${r2(loc.lon)}`
    + `&start_date=${start}&end_date=${end}&hourly=${ARCHIVE_HOURLY_VARS.join(',')}`
    + '&timeformat=unixtime&timezone=GMT';
  const ttl = year >= thisYear ? 12 * 3600e3 : Infinity;
  const days = year >= thisYear ? (now - Date.UTC(year, 0, 1)) / 864e5 + 1 : 366;
  return cachedFetch(`h:${locKey(loc)}:${year}`, ttl, url, weightOf(days, ARCHIVE_HOURLY_VARS.length),
    (j) => toChunk(j.hourly, ARCHIVE_HOURLY_VARS), 1);
}

// One decade of one variable group of daily reanalysis, in the location's local days.
export async function fetchDailyDecade(loc, decade, group, prio = 2) {
  const vars = DAILY_GROUPS[group];
  const now = new Date();
  const thisYear = now.getUTCFullYear();
  const startYear = Math.max(1940, decade);
  const current = decade + 9 >= thisYear;
  const end = current ? ymd(now) : `${decade + 9}-12-31`;
  const url = `${ARCHIVE}?latitude=${r2(loc.lat)}&longitude=${r2(loc.lon)}`
    + `&start_date=${startYear}-01-01&end_date=${end}&daily=${vars.join(',')}`
    + '&timeformat=unixtime&timezone=auto';
  const days = current ? (now - Date.UTC(startYear, 0, 1)) / 864e5 + 1 : 3653;
  // The weight formula is fractional below 10 variables, so don't round it up here.
  const w = Math.max(1, days / 14) * vars.length / 10;
  return cachedFetch(`d:${locKey(loc)}:${decade}:${group}`, current ? 3 * 86400e3 : Infinity, url,
    w, (j) => toChunk(j.daily, vars), prio);
}

// One decade of hourly data for the climatology. Weight is per variable-day, not per
// hour, so hourly costs the same as daily here and gives the time-of-day temperature
// cycle as well. Requested in local time (ISO strings), so each sample can be bucketed
// by local date and hour without time-zone maths.
const LEAP_CUM = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
export const CLIMATE_VARS = { t: 'temperature_2m', p: 'precipitation', c: 'cloud_cover', w: 'wind_speed_10m' };
export async function fetchClimateDecade(loc, decade, prio = 1) {
  const now = new Date();
  const thisYear = now.getUTCFullYear();
  const startYear = Math.max(1940, decade);
  // Only complete years are used, so the current decade stops at the end of last year.
  const lastYear = Math.min(decade + 9, thisYear - 1);
  const names = Object.values(CLIMATE_VARS);
  const url = `${ARCHIVE}?latitude=${r2(loc.lat)}&longitude=${r2(loc.lon)}`
    + `&start_date=${startYear}-01-01&end_date=${lastYear}-12-31&hourly=${names.join(',')}&timezone=auto`;
  const days = (Date.UTC(lastYear + 1, 0, 1) - Date.UTC(startYear, 0, 1)) / 864e5;
  const w = Math.max(1, days / 14) * names.length / 10;
  return cachedFetch(`cl:${locKey(loc)}:${decade}:${lastYear}`, Infinity, url, w, (j) => {
    const time = j.hourly.time;
    const n = time.length;
    const cell = new Uint16Array(n), year = new Uint16Array(n);
    for (let i = 0; i < n; i++) {
      const s = time[i];
      cell[i] = (LEAP_CUM[+s.slice(5, 7) - 1] + +s.slice(8, 10) - 1) * 24 + +s.slice(11, 13);
      year[i] = +s.slice(0, 4);
    }
    const v = {};
    for (const [k, name] of Object.entries(CLIMATE_VARS)) {
      const src = j.hourly[name], arr = new Float32Array(n);
      for (let i = 0; i < n; i++) arr[i] = src[i] == null ? NaN : src[i];
      v[k] = arr;
    }
    return { cell, year, v };
  }, prio);
}

// Ensemble runs from five forecast centres (ECMWF 51, ICON 40, GFS 31, GEM 21, UKMO 18
// members). Kept as raw members so they can be pooled with the deterministic models.
export const ENSEMBLE_SYSTEMS = ['ecmwf_ifs025', 'icon_seamless', 'gfs025', 'gem_global', 'ukmo_global_ensemble_20km'];
export const BAND_VARS = ['temperature_2m', 'wind_speed_10m'];
export async function fetchEnsemble(loc) {
  const url = `https://ensemble-api.open-meteo.com/v1/ensemble?latitude=${r2(loc.lat)}&longitude=${r2(loc.lon)}`
    + `&hourly=${BAND_VARS.join(',')}&models=${ENSEMBLE_SYSTEMS.join(',')}&past_days=1&forecast_days=16&timeformat=unixtime`;
  const w = weightOf(17, BAND_VARS.length * 161);
  return cachedFetch(`ens2:${locKey(loc)}`, 3 * 3600e3, url, w, (j) => {
    const h = j.hourly, n = h.time.length;
    const t = new Float64Array(n);
    for (let i = 0; i < n; i++) t[i] = h.time[i] * 1000;
    const systems = {};
    for (const [key, src] of Object.entries(h)) {
      if (key === 'time') continue;
      const name = BAND_VARS.find((v) => key.startsWith(v));
      if (!name) continue;
      const sys = key.slice(name.length).replace(/^_member\d+/, '').replace(/^_/, '') || 'default';
      const arr = new Float32Array(n);
      let any = false;
      for (let i = 0; i < n; i++) { if (src[i] == null) arr[i] = NaN; else { arr[i] = src[i]; any = true; } }
      if (!any) continue;
      ((systems[sys] ||= {})[name] ||= []).push(arr);
    }
    return { t, systems };
  }, 0);
}

export async function geocode(q) {
  const url = `${GEO}?name=${encodeURIComponent(q)}&count=8&language=en&format=json`;
  const j = await fetchJSON(url, 1, 0);
  return (j.results || []).map((r) => ({
    name: r.name,
    region: [r.admin1, r.country].filter(Boolean).join(', '),
    country: r.country_code,
    lat: r.latitude, lon: r.longitude,
  }));
}

export async function reverseGeocode(lat, lon) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&lat=${r2(lat)}&lon=${r2(lon)}`;
    const r = await fetch(url, { headers: { 'Accept-Language': navigator.language || 'en' } });
    const j = await r.json();
    const a = j.address || {};
    const name = a.city || a.town || a.village || a.hamlet || a.municipality || a.suburb || a.county || j.name;
    return {
      name: name || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
      region: [a.state || a.county, a.country].filter(Boolean).join(', '),
      country: (a.country_code || '').toUpperCase(),
    };
  } catch {
    return { name: `${lat.toFixed(2)}, ${lon.toFixed(2)}`, region: '', country: '' };
  }
}
