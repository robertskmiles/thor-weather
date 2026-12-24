// A location's weather data: forecast (primary model + comparison models), hourly and
// daily reanalysis history, and a climatology derived from recent decades.

import {
  fetchForecast, fetchComparison, fetchHourlyYear, fetchDailyDecade, DAILY_VAR_GROUP,
  fetchClimateDecade, fetchEnsemble,
} from './api.js';
import { Zone, HOUR, DAY, leapDoy } from './tz.js';

export function lowerBound(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < x) lo = mid + 1; else hi = mid;
  }
  return lo;
}

export const nowHour = () => Math.floor(Date.now() / HOUR) * HOUR;

// How long to wait before retrying a failed load: until a quota block lifts, else 2 min.
const retryDelay = (e) => (e && e.resumeAt ? Math.max(5e3, e.resumeAt - Date.now()) : 120e3);

const DAILY_FROM_HOURLY = {
  temperature_2m_max: ['temperature_2m', 'max'],
  temperature_2m_min: ['temperature_2m', 'min'],
  dew_point_2m_mean: ['dew_point_2m', 'mean'],
  precipitation_sum: ['precipitation', 'sum'],
  snowfall_sum: ['snowfall', 'sum'],
  cloud_cover_mean: ['cloud_cover', 'mean'],
  wind_speed_10m_max: ['wind_speed_10m', 'max'],
  wind_direction_10m_dominant: ['wind_direction_10m', 'dir'],
  pressure_msl_mean: ['pressure_msl', 'mean'],
  relative_humidity_2m_mean: ['relative_humidity_2m', 'mean'],
  precipitation_probability_max: ['precipitation_probability', 'max'],
  weather_code: ['weather_code', 'max'],
};

// Aggregate an hourly chunk into local days. Days with fewer than 18 valid hours are
// dropped (a model's horizon often ends mid-day, which would fake a low max).
export function aggregateDaily(chunk, zone) {
  const { t } = chunk;
  const days = [];
  let cur = null;
  for (let i = 0; i < t.length; i++) {
    const d0 = zone.startOfDay(t[i] - 60e3); // hourly sums cover the preceding hour
    if (!cur || cur.t !== d0) { cur = { t: d0, i0: i, i1: i }; days.push(cur); }
    cur.i1 = i + 1;
  }
  const temp = chunk.v.temperature_2m;
  const keep = days.filter((d) => {
    let n = 0;
    for (let i = d.i0; i < d.i1; i++) if (!Number.isNaN(temp[i])) n++;
    return n >= 18;
  });
  const out = { t: new Float64Array(keep.map((d) => d.t)), v: {} };
  for (const [name, [src, how]] of Object.entries(DAILY_FROM_HOURLY)) {
    const s = chunk.v[src];
    if (!s) continue;
    const dir = how === 'dir' ? chunk.v.wind_speed_10m : null;
    const arr = new Float32Array(keep.length);
    keep.forEach((d, k) => {
      let acc = how === 'max' ? -Infinity : how === 'min' ? Infinity : 0, n = 0, sx = 0, sy = 0;
      for (let i = d.i0; i < d.i1; i++) {
        const x = s[i];
        if (Number.isNaN(x)) continue;
        n++;
        if (how === 'max') acc = Math.max(acc, x);
        else if (how === 'min') acc = Math.min(acc, x);
        else if (how === 'dir') {
          const w = dir && !Number.isNaN(dir[i]) ? dir[i] : 1;
          sx += w * Math.sin(x * Math.PI / 180); sy += w * Math.cos(x * Math.PI / 180);
        } else acc += x;
      }
      if (!n) arr[k] = NaN;
      else if (how === 'mean') arr[k] = acc / n;
      else if (how === 'dir') arr[k] = (Math.atan2(sx, sy) * 180 / Math.PI + 360) % 360;
      else arr[k] = acc;
    });
    out.v[name] = arr;
  }
  return out;
}

function percentile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function smoothCircular(arr, radius) {
  const n = arr.length, out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let k = -radius; k <= radius; k++) {
      const x = arr[(i + k + n) % n];
      if (!Number.isNaN(x)) { s += x; c++; }
    }
    out[i] = c ? s / c : NaN;
  }
  return out;
}

// Day-of-year climatology from hourly climate chunks ({cell, year, v: {t, p, c, w}}, see
// api.fetchClimateDecade). Daily highs/lows, totals and means are aggregated per local
// day; each day of year then pools a ±7-day window across all years. The time-of-day
// temperature percentiles ride along as `.hourly`.
export function computeClimate(chunks, fromYear, toYear) {
  const N = 366, WIN = 7;
  const keys = ['hi', 'lo', 'pr', 'cc', 'ws'];
  const buckets = {};
  for (const k of keys) buckets[k] = Array.from({ length: N }, () => []);
  const years = new Set();
  for (const c of chunks) {
    const { t: tv, p: pv, c: cv, w: wv } = c.v;
    let cur = null;
    const flush = () => {
      if (!cur) return;
      if (cur.tn >= 20) { buckets.hi[cur.doy].push(cur.tmax); buckets.lo[cur.doy].push(cur.tmin); years.add(cur.y); }
      if (cur.pn >= 20) buckets.pr[cur.doy].push(cur.psum);
      if (cur.cn >= 20) buckets.cc[cur.doy].push(cur.csum / cur.cn);
      if (cur.wn >= 20) buckets.ws[cur.doy].push(cur.wmax);
    };
    for (let i = 0; i < c.cell.length; i++) {
      const y = c.year[i];
      if (y < fromYear || y > toYear) continue;
      const doy = (c.cell[i] / 24) | 0;
      if (!cur || cur.y !== y || cur.doy !== doy) {
        flush();
        cur = { y, doy, tmax: -Infinity, tmin: Infinity, tn: 0, psum: 0, pn: 0, csum: 0, cn: 0, wmax: -Infinity, wn: 0 };
      }
      const t = tv[i], p = pv[i], cc = cv[i], w = wv[i];
      if (!Number.isNaN(t)) { if (t > cur.tmax) cur.tmax = t; if (t < cur.tmin) cur.tmin = t; cur.tn++; }
      if (!Number.isNaN(p)) { cur.psum += p; cur.pn++; }
      if (!Number.isNaN(cc)) { cur.csum += cc; cur.cn++; }
      if (!Number.isNaN(w)) { if (w > cur.wmax) cur.wmax = w; cur.wn++; }
    }
    flush();
  }
  if (!years.size) return null;
  const pooled = (k, doy) => {
    const all = [];
    for (let d = -WIN; d <= WIN; d++) for (const x of buckets[k][(doy + d + N) % N]) all.push(x);
    return all;
  };
  const mk = () => new Float32Array(N);
  const out = {
    years: [Math.min(...years), Math.max(...years)], nYears: years.size,
    hi: { p10: mk(), p25: mk(), mean: mk(), p75: mk(), p90: mk(), max: mk() },
    lo: { p10: mk(), p25: mk(), mean: mk(), p75: mk(), p90: mk(), min: mk() },
    wet: mk(), pr: mk(), cc: mk(), ws: mk(),
  };
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
  for (let doy = 0; doy < N; doy++) {
    for (const k of ['hi', 'lo']) {
      const s = pooled(k, doy).sort((a, b) => a - b);
      const o = out[k];
      o.p10[doy] = percentile(s, 0.1); o.p25[doy] = percentile(s, 0.25);
      o.p75[doy] = percentile(s, 0.75); o.p90[doy] = percentile(s, 0.9);
      o.mean[doy] = mean(s);
      if (k === 'hi') o.max[doy] = s.length ? s[s.length - 1] : NaN;
      else o.min[doy] = s.length ? s[0] : NaN;
    }
    const pr = pooled('pr', doy);
    out.wet[doy] = pr.length ? 100 * pr.filter((x) => x >= 1).length / pr.length : NaN;
    out.pr[doy] = mean(pr);
    out.cc[doy] = mean(pooled('cc', doy));
    out.ws[doy] = mean(pooled('ws', doy));
  }
  const R = 5;
  for (const k of ['hi', 'lo']) for (const q of Object.keys(out[k])) out[k][q] = smoothCircular(out[k][q], R);
  for (const k of ['wet', 'pr', 'cc', 'ws']) out[k] = smoothCircular(out[k], R);
  out.hourly = computeHourlyClimate(chunks, fromYear, toYear);
  return out;
}

// Time-of-day climatology: for every (day of year, local hour) cell, percentiles of the
// hourly temperature, pooled over ±7 days and all years. Arrays are 366×24, row-major.
export function computeHourlyClimate(chunks, fromYear, toYear) {
  const N = 366 * 24, WIN = 7;
  const buckets = Array.from({ length: N }, () => []);
  let n = 0;
  for (const c of chunks) {
    const tv = c.v.t;
    for (let i = 0; i < tv.length; i++) {
      const y = c.year[i];
      if (y < fromYear || y > toYear) continue;
      const x = tv[i];
      if (Number.isNaN(x)) continue;
      buckets[c.cell[i]].push(x);
      n++;
    }
  }
  if (!n) return null;
  const mk = () => new Float32Array(N);
  const out = { p10: mk(), p25: mk(), mean: mk(), p75: mk(), p90: mk() };
  const pool = [];
  for (let doy = 0; doy < 366; doy++) {
    for (let h = 0; h < 24; h++) {
      pool.length = 0;
      for (let d = -WIN; d <= WIN; d++) {
        for (const x of buckets[((doy + d + 366) % 366) * 24 + h]) pool.push(x);
      }
      const k = doy * 24 + h;
      if (!pool.length) { for (const a of Object.values(out)) a[k] = NaN; continue; }
      pool.sort((a, b) => a - b);
      out.p10[k] = percentile(pool, 0.1); out.p25[k] = percentile(pool, 0.25);
      out.p75[k] = percentile(pool, 0.75); out.p90[k] = percentile(pool, 0.9);
      let sum = 0; for (const x of pool) sum += x;
      out.mean[k] = sum / pool.length;
    }
  }
  // Light smoothing across days (same hour) to remove sampling noise.
  for (const key of Object.keys(out)) {
    const a = out[key], b = new Float32Array(N);
    for (let doy = 0; doy < 366; doy++) {
      for (let h = 0; h < 24; h++) {
        let s = 0, c = 0;
        for (let d = -3; d <= 3; d++) {
          const x = a[((doy + d + 366) % 366) * 24 + h];
          if (!Number.isNaN(x)) { s += x; c++; }
        }
        b[doy * 24 + h] = c ? s / c : NaN;
      }
    }
    out[key] = b;
  }
  return out;
}

// Bilinear lookup into a 366×24 time-of-day climatology at fractional doy and hour.
export function climHourAt(arr, doyF, hourF) {
  const d0 = Math.floor(doyF), fd = doyF - d0;
  const h0 = Math.floor(hourF), fh = hourF - h0;
  const at = (d, h) => {
    d += Math.floor(h / 24); h = ((h % 24) + 24) % 24;
    return arr[(((d % 366) + 366) % 366) * 24 + h];
  };
  const a = at(d0, h0) + (at(d0, h0 + 1) - at(d0, h0)) * fh;
  const b = at(d0 + 1, h0) + (at(d0 + 1, h0 + 1) - at(d0 + 1, h0)) * fh;
  return a + (b - a) * fd;
}

// Linear interpolation into a 366-entry circular climatology array at fractional doy.
export function climAt(arr, doyF) {
  const n = arr.length;
  const i = Math.floor(doyF), f = doyF - i;
  const a = arr[((i % n) + n) % n], b = arr[(((i + 1) % n) + n) % n];
  return a + (b - a) * f;
}

export class Dataset extends EventTarget {
  constructor(loc, model = 'best_match') {
    super();
    this.loc = loc;
    this.model = model;
    this.zone = new Zone(loc.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone);
    this.fc = null;
    this.dailyFc = null;
    this.current = null;
    this.cmp = null;
    this.hourly = new Map(); // year -> chunk | 'loading' | 'error'
    this.daily = new Map(); // `${decade}:${group}` -> chunk | 'loading' | 'error'
    this.climate = null;
    this.status = '';
    this.destroyed = false;
  }

  changed(what) {
    if (!this.destroyed) this.dispatchEvent(new CustomEvent('change', { detail: what }));
  }

  async loadForecast() {
    const f = await fetchForecast(this.loc, this.model);
    if (this.destroyed) return;
    this.zone = new Zone(f.timezone);
    this.loc.timezone = f.timezone;
    this.elevation = f.elevation;
    this.fc = f.chunk;
    this.current = f.current;
    this.fcFetchedAt = f.fetchedAt;
    this.dailyFc = aggregateDaily(this.fc, this.zone);
    this.changed('forecast');
  }

  async setModel(model) {
    this.model = model;
    await this.loadForecast();
  }

  async loadComparison() {
    try {
      this.cmp = await fetchComparison(this.loc);
      this.buildBand();
      this.changed('cmp');
    } catch (e) {
      console.warn('comparison models failed', e);
    }
  }

  get fcStart() { return this.fc ? this.fc.t[0] : Infinity; }
  get dailyFcStart() { return this.dailyFc && this.dailyFc.t.length ? this.dailyFc.t[0] : Infinity; }

  // Kick off loads needed to draw [t0, t1] in the given mode. `groups` lists the daily
  // variable groups the visible panes need; temperature always comes first.
  ensure(t0, t1, mode, groups = ['t']) {
    const min = Date.UTC(1940, 0, 1);
    if (mode === 'hourly') {
      const end = Math.min(t1, this.fcStart);
      if (t0 < end) {
        const y0 = new Date(Math.max(t0, min)).getUTCFullYear();
        const y1 = new Date(end).getUTCFullYear();
        for (let y = y0; y <= y1; y++) this.ensureHourlyYear(y);
      }
    } else {
      const end = Math.min(t1, this.dailyFcStart);
      // Accumulated precipitation needs its whole year, even if the view starts later.
      if (groups.includes('p') && t0 >= end) {
        const jan1 = this.zone.fromLocal(this.zone.parts(t0).y, 0, 1);
        if (jan1 < this.dailyFcStart) this.ensureDailyDecade(Math.floor(new Date(jan1 + DAY).getUTCFullYear() / 10) * 10, 'p', 4);
      }
      if (t0 < end) {
        const d0 = Math.floor(new Date(Math.max(t0, min)).getUTCFullYear() / 10) * 10;
        const d1 = Math.floor(new Date(end).getUTCFullYear() / 10) * 10;
        const mid = new Date((t0 + t1) / 2).getUTCFullYear();
        const list = [];
        for (let d = d0; d <= d1; d += 10) list.push(d);
        list.sort((a, b) => Math.abs(a + 5 - mid) - Math.abs(b + 5 - mid));
        const order = ['t', ...groups.filter((g) => g !== 't')];
        order.forEach((g, gi) => list.forEach((d, di) => this.ensureDailyDecade(d, g, (g === 't' ? 2 : 4) + gi * 0.1 + di * 0.001)));
      }
    }
  }

  async ensureHourlyYear(y) {
    if (this.hourly.has(y)) return;
    this.hourly.set(y, 'loading');
    this.changed('loading');
    try {
      const c = await fetchHourlyYear(this.loc, y);
      if (this.destroyed) return;
      this.hourly.set(y, c);
      this.changed('hourly');
    } catch (e) {
      console.warn('hourly history failed', y, e);
      this.hourly.set(y, 'error');
      this.changed('error');
      setTimeout(() => { if (this.hourly.get(y) === 'error') { this.hourly.delete(y); this.changed('retry'); } }, retryDelay(e));
    }
  }

  async ensureDailyDecade(d, g, prio = 2) {
    const key = `${d}:${g}`;
    const have = this.daily.get(key);
    if (have) return have.t ? have : null;
    this.daily.set(key, 'loading');
    this.changed('loading');
    try {
      const c = await fetchDailyDecade(this.loc, d, g, prio);
      if (this.destroyed) return null;
      this.daily.set(key, c);
      this.changed('daily');
      return c;
    } catch (e) {
      console.warn('daily history failed', key, e);
      this.daily.set(key, 'error');
      this.changed('error');
      setTimeout(() => { if (this.daily.get(key) === 'error') { this.daily.delete(key); this.changed('retry'); } }, retryDelay(e));
      return null;
    }
  }

  // Climate from complete years of the last two decades (2010 onwards), fetched once
  // per location and cached for good. The newer decade comes first so bands appear
  // quickly, then sharpen when the older one arrives.
  async ensureClimate() {
    if (this.climateStarted) return;
    this.climateStarted = true;
    const thisYear = new Date().getUTCFullYear();
    const dec = Math.floor((thisYear - 1) / 10) * 10;
    this.climateDecades = [dec, dec - 10];
    this.climateYears = [dec - 10, thisYear - 1];
    this.climateChunks ||= new Map();
    this.climateLoading = new Set(this.climateDecades.filter((d) => !this.climateChunks.has(d)));
    this.changed('loading');
    let failure = null;
    await Promise.all([...this.climateLoading].map(async (d) => {
      try {
        const c = await fetchClimateDecade(this.loc, d);
        if (this.destroyed) return;
        this.climateChunks.set(d, c);
      } catch (e) {
        console.warn('climate failed', d, e);
        failure = e;
      }
      this.climateLoading.delete(d);
      this.scheduleClimate();
    }));
    if (failure && !this.destroyed) {
      this.changed('error');
      setTimeout(() => { if (!this.destroyed) { this.climateStarted = false; this.ensureClimate(); } }, retryDelay(failure));
    }
  }

  scheduleClimate() {
    clearTimeout(this.climTimer);
    // Deferred so the number crunching doesn't land in the middle of a gesture.
    this.climTimer = setTimeout(() => this.rebuildClimate(), 50);
  }

  rebuildClimate() {
    const chunks = [...this.climateChunks.values()];
    if (!chunks.length) return;
    const c = computeClimate(chunks, this.climateYears[0], this.climateYears[1]);
    if (c) {
      this.climate = c;
      this.changed('climate');
    }
  }

  async loadEnsemble() {
    try {
      this.ens = await fetchEnsemble(this.loc);
      this.buildBand();
    } catch (e) {
      console.warn('ensemble failed', e);
    }
  }

  // The uncertainty band: weighted percentiles per hour over every ensemble member and
  // every deterministic model. Each ensemble system, and the deterministic models as a
  // group, gets equal total weight, so no single centre dominates.
  buildBand() {
    const e = this.ens;
    if (!e) return;
    const groups = []; // { var: [Float32Array aligned to e.t] }
    for (const sys of Object.values(e.systems)) groups.push(sys);
    if (this.cmp) {
      const det = {};
      for (const [id, c] of Object.entries(this.cmp)) {
        if (id === 'best_match') continue;
        for (const name of ['temperature_2m', 'wind_speed_10m']) {
          if (!c.v[name]) continue;
          const arr = new Float32Array(e.t.length).fill(NaN);
          for (let i = 0; i < e.t.length; i++) {
            const k = lowerBound(c.t, e.t[i]);
            if (k < c.t.length && c.t[k] === e.t[i]) arr[i] = c.v[name][k];
          }
          (det[name] ||= []).push(arr);
        }
      }
      groups.push(det);
    }
    const n = e.t.length;
    const band = { t: e.t };
    const pairs = [];
    for (const name of ['temperature_2m', 'wind_speed_10m']) {
      const q = { p10: new Float32Array(n), p25: new Float32Array(n), p50: new Float32Array(n), p75: new Float32Array(n), p90: new Float32Array(n), groups: new Uint8Array(n) };
      for (let i = 0; i < n; i++) {
        pairs.length = 0;
        let ng = 0;
        for (const g of groups) {
          const ms = g[name];
          if (!ms) continue;
          let cnt = 0;
          for (const m of ms) if (!Number.isNaN(m[i])) cnt++;
          if (!cnt) continue;
          ng++;
          for (const m of ms) if (!Number.isNaN(m[i])) pairs.push([m[i], 1 / cnt]);
        }
        q.groups[i] = ng;
        if (ng < 2) { q.p10[i] = q.p25[i] = q.p50[i] = q.p75[i] = q.p90[i] = NaN; continue; }
        pairs.sort((a, b) => a[0] - b[0]);
        let total = 0;
        for (const p of pairs) total += p[1];
        const at = (f) => {
          // Weighted percentile with each sample centred on its share of the weight.
          let cum = 0;
          for (let k = 0; k < pairs.length; k++) {
            const mid = cum + pairs[k][1] / 2;
            if (mid / total >= f) {
              if (k === 0) return pairs[0][0];
              const prevMid = cum - pairs[k - 1][1] / 2;
              const fr = (f * total - prevMid) / (mid - prevMid);
              return pairs[k - 1][0] + (pairs[k][0] - pairs[k - 1][0]) * fr;
            }
            cum += pairs[k][1];
          }
          return pairs[pairs.length - 1][0];
        };
        q.p10[i] = at(0.1); q.p25[i] = at(0.25); q.p50[i] = at(0.5); q.p75[i] = at(0.75); q.p90[i] = at(0.9);
      }
      band[name] = q;
    }
    this.band = band;
    this.changed('ens');
  }

  // Band percentiles at hour t: { p10, p25, p50, p75, p90 } or null.
  ensAt(name, t) {
    const e = this.band && this.band[name];
    if (!e) return null;
    const th = Math.round(t / HOUR) * HOUR;
    const i = lowerBound(this.band.t, th);
    if (i >= this.band.t.length || this.band.t[i] !== th || Number.isNaN(e.p50[i])) return null;
    return { p10: e.p10[i], p25: e.p25[i], p50: e.p50[i], p75: e.p75[i], p90: e.p90[i], groups: e.groups[i] };
  }

  loadingWhat() {
    const parts = [];
    for (const [y, c] of this.hourly) if (c === 'loading') parts.push(String(y));
    const decs = new Set();
    for (const [k, c] of this.daily) if (c === 'loading') decs.add(`${k.split(':')[0]}s`);
    if (this.climateLoading && this.climateLoading.size) parts.push('climate');
    return [...parts, ...[...decs].sort()];
  }

  // ---- hourly access -----------------------------------------------------------------
  // Segments are { t, v, i0, i1 } index ranges into chunk arrays, sorted by time.

  pastSegs(name, t0, t1) {
    const out = [];
    const cut = this.fcStart;
    const nh = nowHour();
    const lo = t0 - 2 * HOUR, hi = t1 + 2 * HOUR;
    if (lo < cut) {
      const years = [...this.hourly.keys()].sort((a, b) => a - b);
      for (const y of years) {
        const c = this.hourly.get(y);
        if (!c || !c.t || !c.v[name] || !c.t.length) continue;
        if (c.t[c.t.length - 1] < lo || c.t[0] > hi) continue;
        const i0 = lowerBound(c.t, lo);
        const i1 = lowerBound(c.t, Math.min(hi, cut));
        if (i1 > i0) out.push({ t: c.t, v: c.v[name], i0, i1, c });
      }
    }
    if (this.fc && this.fc.v[name] && hi >= cut) {
      const i0 = lowerBound(this.fc.t, Math.max(lo, cut));
      const i1 = Math.min(lowerBound(this.fc.t, Math.min(hi, nh) + 1), this.fc.t.length);
      if (i1 > i0) out.push({ t: this.fc.t, v: this.fc.v[name], i0, i1, c: this.fc });
    }
    return out;
  }

  // Forecast from the current hour onward for the primary model or a comparison model.
  fcSeg(name, model = null) {
    const nh = nowHour();
    let c;
    if (!model || model === this.model) c = this.fc;
    else c = this.cmp && this.cmp[model];
    if (!c || !c.v[name]) return null;
    const i0 = lowerBound(c.t, nh);
    let i1 = c.t.length;
    const v = c.v[name];
    while (i1 > i0 && Number.isNaN(v[i1 - 1])) i1--;
    if (i1 <= i0) return null;
    return { t: c.t, v, i0, i1, c };
  }

  // Value of a variable at hour t (past or primary forecast), or NaN.
  hourlyAt(name, t) {
    const th = Math.round(t / HOUR) * HOUR;
    const src = th >= this.fcStart ? this.fc : this.hourly.get(new Date(th).getUTCFullYear());
    if (!src || !src.t || !src.v[name]) return NaN;
    const i = lowerBound(src.t, th);
    return i < src.t.length && src.t[i] === th ? src.v[name][i] : NaN;
  }

  cmpAt(model, name, t) {
    const c = this.cmp && this.cmp[model];
    if (!c || !c.v[name]) return NaN;
    const th = Math.round(t / HOUR) * HOUR;
    const i = lowerBound(c.t, th);
    return i < c.t.length && c.t[i] === th ? c.v[name][i] : NaN;
  }

  // ---- daily access ------------------------------------------------------------------

  dailySegs(name, t0, t1) {
    const out = [];
    const cut = this.dailyFcStart;
    const lo = t0 - 2 * DAY, hi = t1 + DAY;
    if (lo < cut) {
      const g = DAILY_VAR_GROUP[name];
      const decs = [...this.daily.keys()].filter((k) => k.endsWith(`:${g}`)).sort();
      for (const d of decs) {
        const c = this.daily.get(d);
        if (!c || !c.t || !c.v[name] || !c.t.length) continue;
        if (c.t[c.t.length - 1] < lo || c.t[0] > hi) continue;
        const i0 = lowerBound(c.t, lo);
        const i1 = lowerBound(c.t, Math.min(hi, cut));
        if (i1 > i0) out.push({ t: c.t, v: c.v[name], i0, i1, c });
      }
    }
    const f = this.dailyFc;
    if (f && f.v[name] && hi >= cut) {
      const i0 = lowerBound(f.t, Math.max(lo, cut));
      const i1 = lowerBound(f.t, hi);
      if (i1 > i0) out.push({ t: f.t, v: f.v[name], i0, i1, c: f });
    }
    return out;
  }

  dailyAt(name, t) {
    const d0 = this.zone.startOfDay(t);
    const segs = this.dailySegs(name, d0, d0 + 1);
    for (const s of segs) {
      const i = lowerBound(s.t, d0 - 2 * HOUR);
      if (i < s.t.length && Math.abs(s.t[i] - d0) < 3 * HOUR) return s.v[i];
    }
    return NaN;
  }

  destroy() { this.destroyed = true; }
}
