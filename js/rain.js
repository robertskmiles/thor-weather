// Rain totals: hourly precipitation grouped into events, and accumulation since 1 January.

import { HOUR, DAY } from './tz.js';
import { lowerBound } from './data.js';

export const DRY_GAP = 4; // dry hours that end an event
const LONG_EVENT = 36;    // events longer than this many hours are split by day...
const MIN_PART = 6;       // ...but a first or last part shorter than this joins its neighbour
const WET = 0.05;         // mm in an hour; the data's resolution is 0.1
const PAD = 3 * DAY;      // look this far outside the view, so events at its edges are whole

// Hourly precipitation in [t0, t1] as [{ t, v, sn }], history then forecast. Each value
// covers the hour ending at t. Missing hours are left out.
function hourlyRain(ds, t0, t1) {
  const out = [];
  const add = (c, lo, hi) => {
    const p = c && c.v && c.v.precipitation;
    if (!p) return;
    const sn = c.v.snowfall;
    for (let i = lowerBound(c.t, lo); i < c.t.length && c.t[i] <= hi; i++) {
      if (!Number.isNaN(p[i])) out.push({ t: c.t[i], v: p[i], sn: (sn && sn[i]) || 0 });
    }
  };
  const cut = ds.fcStart;
  if (t0 < cut) {
    const y1 = new Date(Math.min(t1, cut)).getUTCFullYear();
    for (let y = new Date(t0).getUTCFullYear(); y <= y1; y++) add(ds.hourly.get(y), t0, Math.min(t1, cut - 1));
  }
  add(ds.fc, Math.max(t0, cut), t1);
  return out;
}

// Group hours into events. An event runs from its first wet hour to its last, ends after
// DRY_GAP dry hours, and may cross midnight. Rain lasting over LONG_EVENT hours is split by local day.
// Returns [{ t0, t1, total, snow, peak, partial, pts: [{ t, v, cum }] }]; `partial` marks
// events cut off by missing data, whose real total may be higher.
export function groupEvents(hours, zone) {
  const runs = [];
  let cur = null;
  hours.forEach((h, i) => {
    if (cur && i && h.t - hours[i - 1].t > HOUR) { // hole in the data
      if (hours[i - 1].t === cur.last) cur.cutEnd = true;
      cur = null;
    }
    if (!(h.v > WET)) return;
    if (!cur || h.t - cur.last > DRY_GAP * HOUR) {
      cur = { i0: i, i1: i, last: h.t, cutStart: i === 0 || h.t - hours[i - 1].t > HOUR, cutEnd: false };
      runs.push(cur);
    }
    cur.i1 = i;
    cur.last = h.t;
  });
  if (cur && cur.i1 === hours.length - 1) cur.cutEnd = true;

  const events = [];
  for (const r of runs) {
    const hs = hours.slice(r.i0, r.i1 + 1);
    const parts = hs.length > LONG_EVENT ? splitByDay(hs, zone) : [hs];
    parts.forEach((p, k) => {
      let a = 0, b = p.length - 1;
      while (a < b && !(p[a].v > WET)) a++;
      while (b > a && !(p[b].v > WET)) b--;
      const e = {
        t0: p[a].t - HOUR, t1: p[b].t, total: 0, snow: 0, peak: 0, pts: [],
        partial: (k === 0 && r.cutStart) || (k === parts.length - 1 && r.cutEnd),
      };
      for (let i = a; i <= b; i++) {
        e.total += p[i].v; e.snow += p[i].sn; e.peak = Math.max(e.peak, p[i].v);
        e.pts.push({ t: p[i].t, v: p[i].v, cum: e.total });
      }
      if (e.total > WET) events.push(e);
    });
  }
  return events;
}

function splitByDay(hs, zone) {
  const parts = [];
  let day = null;
  for (const h of hs) {
    const d = zone.startOfDay(h.t - HOUR); // the hour ending at midnight belongs to the old day
    if (d !== day) { parts.push([]); day = d; }
    parts[parts.length - 1].push(h);
  }
  if (parts.length > 1 && parts[0].length < MIN_PART) parts.splice(0, 2, [...parts[0], ...parts[1]]);
  const n = parts.length;
  if (n > 1 && parts[n - 1].length < MIN_PART) parts.splice(n - 2, 2, [...parts[n - 2], ...parts[n - 1]]);
  return parts;
}

export function rainEvents(ds, t0, t1) {
  return groupEvents(hourlyRain(ds, t0 - PAD, t1 + PAD), ds.zone)
    .filter((e) => e.t1 > t0 && e.t0 < t1);
}

// Event total up to time t.
export function eventSoFar(e, t) {
  let cum = 0;
  for (const p of e.pts) { if (p.t > t) break; cum = p.cum; }
  return cum;
}

// Accumulation since 1 January for each year touching the view:
// [{ year, start, end, pts: [{ t, cum }] }], t being the end of each day. A year whose
// data doesn't reach back to January is left out; a hole ends the line.
export function yearTotals(ds, t0, t1) {
  const { zone } = ds;
  const y0 = zone.parts(t0).y, y1 = zone.parts(t1).y;
  const days = [];
  for (const s of ds.dailySegs('precipitation_sum', zone.fromLocal(y0, 0, 1), t1)) {
    for (let i = s.i0; i < s.i1; i++) if (!Number.isNaN(s.v[i])) days.push([s.t[i], s.v[i]]);
  }
  const out = [];
  let i = 0;
  for (let year = y0; year <= y1; year++) {
    const start = zone.fromLocal(year, 0, 1), end = zone.fromLocal(year + 1, 0, 1);
    while (i < days.length && days[i][0] < start - 2 * HOUR) i++;
    const pts = [];
    let cum = 0, last = start - DAY;
    for (; i < days.length && days[i][0] < end - 2 * HOUR; i++) {
      const [t, v] = days[i];
      if (t - last > 3 * DAY) break;
      cum += v; last = t;
      pts.push({ t: t + DAY, cum });
    }
    out.push({ year, start, end, pts });
  }
  return out;
}

// Average accumulation from 1 January to t, from the climatology's mean daily amounts.
export function averageSoFar(climate, zone, t, year = zone.parts(t).y) {
  if (!climate.prCum) {
    climate.prCum = new Float64Array(367);
    for (let d = 0; d < 366; d++) climate.prCum[d + 1] = climate.prCum[d] + climate.pr[d];
  }
  const c = climate.prCum;
  const f = zone.parts(t).y > year ? 366 : zone.leapDoyFrac(t);
  const d = Math.min(365, Math.floor(f));
  const leap = new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
  return c[d] + (c[d + 1] - c[d]) * (f - d) - (!leap && f >= 60 ? climate.pr[59] : 0);
}
