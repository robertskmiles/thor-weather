// Pane definitions for the graph. Each pane draws one measure against the shared time
// axis and contributes rows to the crosshair readout.

import { HOUR, DAY, DOW_SHORT, hourLabel, uses12h } from './tz.js';
import { lowerBound, climAt, climHourAt } from './data.js';
import { rainEvents, eventSoFar, yearTotals, averageSoFar } from './rain.js';
import { MODELS } from './api.js';
import { drawIcon, describe } from './icons.js';
import { fmt, compass } from './units.js';
import {
  THEME, MODEL_COLORS, FONT, FONT_SMALL, FONT_BOLD, niceScale, strokeSegs, fillSegs, eachVisible,
  rangeOf, haloText, yGrid, paneTitle, arrow,
} from './graph.js';

const modelName = (id) => (MODELS.find((m) => m.id === id) || { name: id }).name;
const modelShort = (id) => (MODELS.find((m) => m.id === id) || { short: id }).short;

// Split segments at a time: [before (t < cut), after (t >= cut)].
function splitAt(segs, cut) {
  const a = [], b = [];
  for (const s of segs) {
    const k = Math.max(s.i0, Math.min(s.i1, lowerBound(s.t, cut)));
    if (k > s.i0) a.push({ ...s, i1: k });
    if (s.i1 > k) b.push({ ...s, i0: k });
  }
  return [a, b];
}

// Sample a climate array across the view every `step` px: [{x, v}].
function climSamples(R, arr, step = 3) {
  // The x -> day-of-year grid is shared by every band in the frame.
  R.climGrid ||= {};
  let grid = R.climGrid[step];
  if (!grid) {
    grid = [];
    for (let x = -step; x <= R.W + step; x += step) grid.push([x, R.zone.leapDoyFrac(R.tAt(x))]);
    R.climGrid[step] = grid;
  }
  return grid.map(([x, d]) => ({ x, v: climAt(arr, d) }));
}

function climBand(R, lower, upper, y, color) {
  const { ctx } = R;
  const lo = climSamples(R, lower), hi = climSamples(R, upper);
  ctx.beginPath();
  hi.forEach((p, i) => (i ? ctx.lineTo(p.x, y(p.v)) : ctx.moveTo(p.x, y(p.v))));
  for (let i = lo.length - 1; i >= 0; i--) ctx.lineTo(lo[i].x, y(lo[i].v));
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function climLine(R, arr, y, color, width = 1, dash = null) {
  const { ctx } = R;
  const pts = climSamples(R, arr);
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = width;
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, y(p.v)) : ctx.moveTo(p.x, y(p.v))));
  ctx.stroke();
  ctx.restore();
}

function climAtT(R, arr, t) { return climAt(arr, R.zone.leapDoyFrac(t)); }

// Time-of-day climatology sampled across the view: [{x, v}].
function climHourSamples(R, arr, step = 3) {
  if (!R.climHourGrid) {
    R.climHourGrid = [];
    for (let x = -step; x <= R.W + step; x += step) {
      const f = R.zone.leapDoyFrac(R.tAt(x));
      const d = Math.floor(f);
      R.climHourGrid.push([x, d, (f - d) * 24]);
    }
  }
  return R.climHourGrid.map(([x, d, hf]) => ({ x, v: climHourAt(arr, d, hf) }));
}
function climHourAtT(R, arr, t) {
  const f = R.zone.leapDoyFrac(t), d = Math.floor(f);
  return climHourAt(arr, d, (f - d) * 24);
}

function fillBetweenPts(R, lo, hi, y, color) {
  const { ctx } = R;
  ctx.beginPath();
  hi.forEach((p, i) => (i ? ctx.lineTo(p.x, y(p.v)) : ctx.moveTo(p.x, y(p.v))));
  for (let i = lo.length - 1; i >= 0; i--) ctx.lineTo(lo[i].x, y(lo[i].v));
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function strokePts(R, pts, y, color, width = 1, dash = null) {
  const { ctx } = R;
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = width;
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p.x, y(p.v)) : ctx.moveTo(p.x, y(p.v))));
  ctx.stroke();
  ctx.restore();
}

// Ensemble percentile band from `from` onward: fills p10–p90, then p25–p75.
function ensembleBand(R, q, y, from) {
  const e = R.ds.band;
  if (!e || !q) return;
  const { ctx } = R;
  const i0 = Math.max(lowerBound(e.t, from), lowerBound(e.t, R.t0 - 2 * HOUR));
  const i1 = Math.min(e.t.length, lowerBound(e.t, R.t1 + 2 * HOUR));
  for (const [a, b, color] of [[q.p10, q.p90, THEME.fcBand], [q.p25, q.p75, THEME.fcBandInner]]) {
    let run = [];
    const flush = () => {
      if (run.length > 1) {
        ctx.beginPath();
        run.forEach((i, k) => (k ? ctx.lineTo(R.x(e.t[i]), y(b[i])) : ctx.moveTo(R.x(e.t[i]), y(b[i]))));
        for (let k = run.length - 1; k >= 0; k--) ctx.lineTo(R.x(e.t[run[k]]), y(a[run[k]]));
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
      }
      run = [];
    };
    for (let i = i0; i < i1; i++) {
      if (Number.isNaN(a[i]) || Number.isNaN(b[i])) { flush(); continue; }
      run.push(i);
    }
    flush();
  }
}

function ensembleRange(R, q, acc, from) {
  const e = R.ds.band;
  if (!e || !q) return;
  const i0 = Math.max(lowerBound(e.t, from), lowerBound(e.t, R.t0));
  const i1 = Math.min(e.t.length, lowerBound(e.t, R.t1));
  for (let i = i0; i < i1; i++) {
    if (q.p10[i] < acc.lo) acc.lo = q.p10[i];
    if (q.p90[i] > acc.hi) acc.hi = q.p90[i];
  }
}

// Climate bands only make sense while individual seasons are still visible.
const LONG_VIEW = 3 * 365 * DAY;
const showClim = (R) => R.span <= LONG_VIEW;

// Per-pixel aggregation of daily segments, for views with many days per pixel.
function perPixel(R, segs) {
  const W = Math.ceil(R.W) + 1;
  const sum = new Float64Array(W), n = new Uint16Array(W), mx = new Float32Array(W).fill(-Infinity);
  eachVisible(R, segs, (t, v) => {
    if (Number.isNaN(v)) return;
    const px = Math.floor(R.x(t + DAY / 2));
    if (px < 0 || px >= W) return;
    sum[px] += v; n[px]++;
    if (v > mx[px]) mx[px] = v;
  }, DAY);
  return { W, sum, n, mx };
}

function strokePixelMean(R, agg, y, color, width = 1.2) {
  const { ctx } = R;
  ctx.save();
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round';
  ctx.beginPath();
  let pen = false;
  for (let px = 0; px < agg.W; px++) {
    if (!agg.n[px]) { pen = false; continue; }
    const yy = y(agg.sum[px] / agg.n[px]);
    if (pen) ctx.lineTo(px + 0.5, yy); else ctx.moveTo(px + 0.5, yy);
    pen = true;
  }
  ctx.stroke();
  ctx.restore();
}

const isFuture = (R, t) => t > R.nowH;

// Comparison-model rows for the readout: one per model, or a single min–max row when the
// screen is narrow.
function modelRows(R, name, t, format, labelFn) {
  const vals = [];
  for (const m of R.cmpModels) {
    const c = R.ds.cmpAt(m, name, t);
    if (!Number.isNaN(c)) vals.push([m, c]);
  }
  if (!vals.length) return [];
  if (R.W < 600) {
    const xs = vals.map(([, v]) => v);
    const lo = Math.min(...xs), hi = Math.max(...xs);
    return [{ value: lo === hi ? format(lo) : `${format(lo)} – ${format(hi)}`, label: `${vals.length} other models`, color: THEME.climLine, at: (lo + hi) / 2, kind: 'please' }];
  }
  return vals.map(([m, v]) => ({ value: format(v), label: labelFn(m), color: MODEL_COLORS[m], at: v, kind: 'please' }));
}

function mix(a, b, k) { return a.map((x, i) => Math.round(x + (b[i] - x) * k)); }
const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
// Clear -> overcast, by day and by night. On the dark theme cloud must not be brighter than
// clear sky, or it reads as the wrong way round.
const skyLut = (clear, overcast) => Array.from({ length: 101 }, (_, i) => rgb(mix(clear, overcast, Math.pow(i / 100, 0.85))));
const SKY_LIGHT = [skyLut([96, 160, 222], [178, 182, 188]), skyLut([34, 48, 86], [96, 101, 110])];
const SKY_DARK = [skyLut([84, 152, 222], [98, 103, 110]), skyLut([36, 58, 118], [50, 53, 59])];
function skyColor(cc, night) {
  return (THEME.dark ? SKY_DARK : SKY_LIGHT)[night ? 1 : 0][Math.round(Math.max(0, Math.min(100, cc)))];
}

// Synthesize a weather code for a past day from daily aggregates.
function codeFromDaily(pr, sn, cc) {
  if (sn >= 5) return 75; if (sn >= 1) return 73; if (sn >= 0.2) return 71;
  if (pr >= 10) return 65; if (pr >= 3) return 63; if (pr >= 1) return 61; if (pr >= 0.3) return 51;
  if (Number.isNaN(cc)) return NaN;
  return cc < 20 ? 0 : cc < 45 ? 1 : cc < 75 ? 2 : 3;
}

function precipColor(rainMm, snowCm, alpha = 1) {
  const snowWater = (snowCm || 0) * 10 / 7;
  const total = Math.max(rainMm || 0, snowWater);
  const f = total > 0 ? Math.min(1, snowWater / total) : 0;
  const c = f > 0.8 ? THEME.snowRgb : f > 0.2 ? THEME.mixedRgb : THEME.rainRgb;
  return `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}

// ---------------------------------------------------------------------------------------

export const headerPane = {
  id: 'header', chrome: true, rigid: true, height: 20,
  draw(R, top, h) {
    const { ctx } = R;
    ctx.fillStyle = THEME.headerBg;
    ctx.fillRect(0, top, R.W, h);
    ctx.font = FONT_BOLD;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    for (const p of R.periods) {
      const xa = R.x(p.t0), xb = R.x(p.t1);
      const va = Math.max(0, xa), vb = Math.min(R.W, xb);
      if (vb <= va) continue;
      if (p.today) { ctx.fillStyle = THEME.todayHeader; ctx.fillRect(va, top, vb - va, h); }
      if (xa > 0) { ctx.fillStyle = THEME.sep; ctx.fillRect(Math.round(xa), top, 1, h); }
      const label = p.labels.find((l) => ctx.measureText(l).width <= vb - va - 10);
      if (!label) continue;
      // Keep the label inside the visible part of its period, sliding with it.
      const w = ctx.measureText(label).width;
      let cx = (va + vb) / 2;
      cx = Math.max(va + w / 2 + 4, Math.min(vb - w / 2 - 4, cx));
      ctx.fillStyle = p.today ? THEME.todayText : THEME.text;
      ctx.fillText(label, cx, top + h / 2 + 0.5);
    }
  },
};

export const axisPane = {
  id: 'axis', chrome: true, rigid: true, height: 19, sepBelow: false,
  draw(R, top, h) {
    const { ctx } = R;
    ctx.fillStyle = THEME.headerBg;
    ctx.fillRect(0, top, R.W, h);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    let lastRight = -Infinity;
    for (const tk of R.ticks.ticks) {
      const px = R.x(tk.t);
      ctx.font = tk.strong ? FONT_BOLD : FONT_SMALL;
      const w = ctx.measureText(tk.label).width;
      if (px - w / 2 < lastRight + 4 || px < -w || px > R.W + w) continue;
      ctx.fillStyle = tk.strong ? THEME.text : THEME.text2;
      ctx.fillText(tk.label, px, top + h / 2 + 0.5);
      ctx.fillStyle = THEME.sep;
      ctx.fillRect(Math.round(px), top, 1, 3);
      lastRight = px + w / 2;
    }
  },
};

// ---------------------------------------------------------------------------------------

export const skyPane = {
  id: 'sky', label: 'Sky', height: 16, dailyGroups: ['c'],
  draw(R, top, h) {
    const { ctx, ds } = R;
    ctx.fillStyle = THEME.skyEmpty;
    ctx.fillRect(0, top, R.W, h);
    const C = ds.climate;
    if (R.mode === 'hourly') {
      if (C) {
        // Beyond the forecast: typical cloud cover, faded.
        for (const s of climSamples(R, C.cc, 4)) {
          ctx.fillStyle = skyColor(s.v, false);
          ctx.globalAlpha = 0.35;
          ctx.fillRect(s.x, top, 4, h - 1);
        }
        ctx.globalAlpha = 1;
      }
      const draw = (segs) => eachVisible(R, segs, (t, v) => {
        if (Number.isNaN(v)) return;
        const night = R.isNight ? R.isNight(t - HOUR / 2) : false;
        ctx.fillStyle = skyColor(v, night);
        const a = R.x(t - HOUR), b = R.x(t);
        ctx.fillRect(Math.floor(a), top, Math.ceil(b - a) + 0.5, h - 1);
      });
      draw(ds.pastSegs('cloud_cover', R.t0, R.t1));
      draw([ds.fcSeg('cloud_cover')]);
    } else {
      if (C && showClim(R)) {
        ctx.globalAlpha = 0.35;
        for (const s of climSamples(R, C.cc, 4)) { ctx.fillStyle = skyColor(s.v, false); ctx.fillRect(s.x, top, 4, h - 1); }
        ctx.globalAlpha = 1;
      }
      const segs = ds.dailySegs('cloud_cover_mean', R.t0, R.t1);
      if (R.dayW < 2) {
        const agg = perPixel(R, segs);
        for (let px = 0; px < agg.W; px++) {
          if (!agg.n[px]) continue;
          ctx.fillStyle = skyColor(agg.sum[px] / agg.n[px], false);
          ctx.fillRect(px, top, 1, h - 1);
        }
      } else {
        eachVisible(R, segs, (t, v) => {
          if (Number.isNaN(v)) return;
          ctx.fillStyle = skyColor(v, false);
          const a = R.x(t), b = R.x(t + DAY);
          ctx.fillRect(Math.floor(a), top, Math.max(1, Math.ceil(b - a)), h - 1);
        }, DAY);
      }
    }
  },
  readout(R, t) {
    const { ds } = R;
    const v = R.mode === 'hourly' ? ds.hourlyAt('cloud_cover', t) : ds.dailyAt('cloud_cover_mean', t);
    const rows = [];
    if (!Number.isNaN(v)) rows.push({ value: `${Math.round(v)}%`, label: 'cloud' });
    else if (ds.climate) rows.push({ value: `${Math.round(climAtT(R, ds.climate.cc, t))}%`, label: 'typical cloud cover' });
    return rows;
  },
};

// ---------------------------------------------------------------------------------------

export const precipProbPane = {
  id: 'precipProb', label: 'Precip. probability', height: 54, dailyGroups: ['p'],
  draw(R, top, h) {
    const { ctx, ds } = R;
    R.bg(top, h);
    const yT = top + 13, yB = top + h - 2;
    const y = (p) => yB - (p / 100) * (yB - yT);
    this._y = y;
    ctx.strokeStyle = THEME.grid;
    ctx.beginPath(); ctx.moveTo(0, Math.round(y(50)) + 0.5); ctx.lineTo(R.W, Math.round(y(50)) + 0.5); ctx.stroke();
    const C = ds.climate;
    if (R.mode === 'hourly') {
      // Past: hours that had precipitation, as bars shaded by intensity.
      eachVisible(R, ds.pastSegs('precipitation', R.t0, R.t1), (t, v) => {
        if (!(v >= 0.1)) return;
        const a = v >= 2 ? 0.85 : v >= 0.5 ? 0.6 : 0.35;
        ctx.fillStyle = `rgba(${THEME.precipPast},${a})`;
        const xa = R.x(t - HOUR), xb = R.x(t);
        ctx.fillRect(xa, yT, Math.max(1, xb - xa), yB - yT);
      });
      if (R.settings.models) {
        for (const m of R.cmpModels) {
          const s = ds.fcSeg('precipitation_probability', m);
          if (s) strokeSegs(R, [s], y, { color: MODEL_COLORS[m], width: 1, offset: -HOUR / 2 });
        }
      }
      const fc = ds.fcSeg('precipitation_probability');
      if (fc) {
        fillSegs(R, [fc], y, yB, { color: THEME.precipFill, offset: -HOUR / 2 });
        strokeSegs(R, [fc], y, { color: THEME.precipLine, width: 1.5, offset: -HOUR / 2 });
      }
    } else {
      if (C && showClim(R)) {
        const pts = climSamples(R, C.wet);
        ctx.beginPath(); ctx.moveTo(pts[0].x, yB);
        for (const p of pts) ctx.lineTo(p.x, y(p.v));
        ctx.lineTo(pts[pts.length - 1].x, yB); ctx.closePath();
        ctx.fillStyle = THEME.typicalFill; ctx.fill();
        climLine(R, C.wet, y, THEME.climLine, 1);
      }
      const [past, fut] = splitAt(ds.dailySegs('precipitation_sum', R.t0, R.t1), R.todayStart);
      if (R.dayW < 1.5) {
        // Dense: fraction of wet days in each pixel column.
        const W = Math.ceil(R.W) + 1;
        const wet = new Uint16Array(W), n = new Uint16Array(W);
        eachVisible(R, past, (t, v) => {
          if (Number.isNaN(v)) return;
          const px = Math.floor(R.x(t + DAY / 2));
          if (px < 0 || px >= W) return;
          n[px]++; if (v >= 1) wet[px]++;
        }, DAY);
        ctx.fillStyle = `rgba(${THEME.precipPast},0.75)`;
        for (let px = 0; px < W; px++) {
          if (!n[px]) continue;
          const f = 100 * wet[px] / n[px];
          ctx.fillRect(px, y(f), 1, yB - y(f));
        }
      } else eachVisible(R, past, (t, v) => {
        if (!(v >= 0.3)) return;
        ctx.fillStyle = `rgba(${THEME.precipPast},${v >= 1 ? 0.75 : 0.35})`;
        const a = R.x(t), b = R.x(t + DAY);
        ctx.fillRect(a, yT, Math.max(1, b - a - (R.dayW > 4 ? 1 : 0)), yB - yT);
      }, DAY);
      const [, futP] = splitAt(ds.dailySegs('precipitation_probability_max', R.t0, R.t1), R.todayStart);
      eachVisible(R, futP, (t, v) => {
        if (Number.isNaN(v)) return;
        ctx.fillStyle = THEME.precipFill;
        const a = R.x(t), b = R.x(t + DAY);
        ctx.fillRect(a, y(v), Math.max(1, b - a - (R.dayW > 4 ? 1 : 0)), yB - y(v));
      }, DAY);
      void fut;
    }
    ctx.font = FONT_SMALL; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    haloText(ctx, '50%', 3, y(50), THEME.text3);
    paneTitle(R, top, R.mode === 'hourly' ? 'Precip. probability' : R.dayW < 1.5 ? 'Share of wet days (≥1 mm)' : `Wet days (≥1 mm)${C && showClim(R) ? ' · grey: typical chance' : ''}`);
  },
  readout(R, t) {
    const { ds } = R;
    const rows = [];
    if (R.mode === 'hourly') {
      if (isFuture(R, t)) {
        const v = ds.hourlyAt('precipitation_probability', t + HOUR / 2);
        if (!Number.isNaN(v)) rows.push({ value: `${Math.round(v)}%`, label: 'chance', color: THEME.precipLine, at: v });
        if (R.settings.models) rows.push(...modelRows(R, 'precipitation_probability', t + HOUR / 2, (c) => `${Math.round(c)}%`, modelShort));
      }
    } else {
      if (t >= R.todayStart) {
        const v = ds.dailyAt('precipitation_probability_max', t);
        if (!Number.isNaN(v)) rows.push({ value: `${Math.round(v)}%`, label: 'max chance', color: THEME.precipLine, at: v });
      }
      if (ds.climate) {
        const w = climAtT(R, ds.climate.wet, t);
        rows.push({ value: `${Math.round(w)}%`, label: 'typical chance of a wet day', color: THEME.climLine, at: w, kind: 'please' });
      }
    }
    return rows;
  },
};

// ---------------------------------------------------------------------------------------

export const tempPane = {
  id: 'temp', label: 'Temperature', flex: 1, dailyGroups: ['t', 'p', 'c'],
  draw(R, top, h) {
    const { ctx, ds, U, settings } = R;
    const T = U.temperature;
    const C = settings.climate && showClim(R) ? ds.climate : null;
    const hourly = R.mode === 'hourly';
    const showIcons = settings.icons && (hourly ? R.dayW >= 40 : R.dayW >= 22);
    const iconRow = showIcons ? (hourly ? 46 : 34) : 0;
    const pTop = top + iconRow + 8, pBot = top + h - 8;

    const acc = { lo: Infinity, hi: -Infinity };
    let past = [], fc = null, dewPast = [], dewFc = null, hiSegs = [], loSegs = [];
    let feelsPast = [], feelsFc = null;
    const cmp = [];
    // In hourly views the climate band follows the time of day, like the original's.
    const CH = hourly && C && C.hourly ? C.hourly : null;
    const ensQ = hourly && settings.uncertainty && ds.band ? ds.band.temperature_2m : null;
    if (hourly) {
      past = ds.pastSegs('temperature_2m', R.t0, R.t1);
      fc = ds.fcSeg('temperature_2m');
      rangeOf(R, past, acc); if (fc) rangeOf(R, [fc], acc);
      if (settings.models) {
        for (const m of R.cmpModels) {
          const s = ds.fcSeg('temperature_2m', m);
          if (s) { cmp.push([m, s]); rangeOf(R, [s], acc); }
        }
      }
      if (settings.dew) {
        dewPast = ds.pastSegs('dew_point_2m', R.t0, R.t1);
        dewFc = ds.fcSeg('dew_point_2m');
        rangeOf(R, dewPast, acc); if (dewFc) rangeOf(R, [dewFc], acc);
      }
      if (settings.feels) {
        feelsPast = ds.pastSegs('apparent_temperature', R.t0, R.t1);
        feelsFc = ds.fcSeg('apparent_temperature');
        rangeOf(R, feelsPast, acc); if (feelsFc) rangeOf(R, [feelsFc], acc);
      }
      if (ensQ) ensembleRange(R, ensQ, acc, R.nowH - HOUR);
    } else {
      hiSegs = ds.dailySegs('temperature_2m_max', R.t0, R.t1);
      loSegs = ds.dailySegs('temperature_2m_min', R.t0, R.t1);
      rangeOf(R, hiSegs, acc, DAY); rangeOf(R, loSegs, acc, DAY);
    }
    if (CH) {
      for (const p of climHourSamples(R, CH.p10, 6)) acc.lo = Math.min(acc.lo, p.v);
      for (const p of climHourSamples(R, CH.p90, 6)) acc.hi = Math.max(acc.hi, p.v);
    } else if (C) {
      for (let x = 0; x <= R.W; x += R.W / 24) {
        const d = R.zone.leapDoyFrac(R.tAt(x));
        acc.lo = Math.min(acc.lo, climAt(C.lo.p10, d));
        acc.hi = Math.max(acc.hi, climAt(C.hi.p90, d));
      }
    }
    if (!(acc.hi >= acc.lo)) { acc.lo = 0; acc.hi = 20; }
    let lo = T.conv(acc.lo), hi = T.conv(acc.hi);
    const pad = (hi - lo) * 0.05 + 0.5;
    lo -= pad; hi += pad;
    const scale = niceScale(lo, hi, Math.max(2, (pBot - pTop) / 34));
    const yDisp = (d) => pBot - (d - lo) / (hi - lo) * (pBot - pTop);
    const y = (c) => yDisp(T.conv(c));
    this._scale = { y, lo, hi };
    this._y = y;

    R.bg(top, h);

    if (CH) {
      fillBetweenPts(R, climHourSamples(R, CH.p10), climHourSamples(R, CH.p90), y, THEME.climOuter);
      fillBetweenPts(R, climHourSamples(R, CH.p25), climHourSamples(R, CH.p75), y, THEME.climMid);
      strokePts(R, climHourSamples(R, CH.mean), y, THEME.climLine, 1);
    } else if (C) {
      climBand(R, C.lo.p10, C.hi.p90, y, THEME.climOuter);
      climBand(R, C.lo.p25, C.hi.p75, y, THEME.climMid);
      climBand(R, C.lo.mean, C.hi.mean, y, THEME.climInner);
      climLine(R, C.hi.max, y, THEME.climLine, 1, [1, 3]);
      climLine(R, C.lo.min, y, THEME.climLine, 1, [1, 3]);
    }

    yGrid(R, top, h, scale, yDisp, (v) => `${Math.round(v * 10) / 10}°`);

    // Freezing line
    const fy = y(0);
    if (fy > pTop && fy < pBot) {
      ctx.save();
      ctx.strokeStyle = THEME.freezing; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(0, Math.round(fy) + 0.5); ctx.lineTo(R.W, Math.round(fy) + 0.5); ctx.stroke();
      ctx.restore();
      ctx.font = FONT_SMALL; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      haloText(ctx, 'freezing', 34, fy - 1, THEME.freezing);
    }

    if (CH && h > 110) {
      ctx.font = FONT_SMALL; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
      const tR = R.tAt(R.W - 4);
      const yy = y(climHourAtT(R, CH.p90, tR));
      if (yy > pTop + 10) haloText(ctx, 'typical for the time of day', R.W - 4, yy - 2, THEME.text3);
    } else if (C && h > 110) {
      // Label the climate bands at the right edge.
      ctx.font = FONT_SMALL; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      const tR = R.tAt(R.W - 4);
      const hiM = climAtT(R, C.hi.mean, tR), loM = climAtT(R, C.lo.mean, tR);
      const yh = y(hiM), yl = y(loM);
      if (yh > pTop + 6) haloText(ctx, `avg high ${fmt(T, hiM)}`, R.W - 4, yh - 7, THEME.text3);
      if (yl < pBot - 6 && yl - yh > 18) haloText(ctx, `avg low ${fmt(T, loM)}`, R.W - 4, yl + 8, THEME.text3);
    }

    if (hourly) {
      if (ensQ) ensembleBand(R, ensQ, y, R.nowH - HOUR);
      if (settings.dew) {
        strokeSegs(R, dewPast, y, { color: THEME.dew, width: 1.1, dash: [4, 3] });
        if (dewFc) strokeSegs(R, [dewFc], y, { color: THEME.dew, width: 1.1, dash: [4, 3] });
      }
      if (settings.feels) {
        strokeSegs(R, feelsPast, y, { color: THEME.feels, width: 1.2, dash: [1.5, 2.5] });
        if (feelsFc) strokeSegs(R, [feelsFc], y, { color: THEME.feels, width: 1.2, dash: [1.5, 2.5] });
      }
      for (const [m, s] of cmp) strokeSegs(R, [s], y, { color: MODEL_COLORS[m], width: 1.1 });
      strokeSegs(R, past, y, { color: THEME.past, width: 1.8 });
      if (fc) strokeSegs(R, [fc], y, { color: THEME.fc, width: 2.2 });
      if (R.dayW >= 70) this.dailyExtremes(R, y, pTop, pBot);
    } else {
      this.dailyBars(R, hiSegs, loSegs, y);
      if (R.span > LONG_VIEW) this.runningMean(R, hiSegs, loSegs, y);
    }

    if (showIcons) this.icons(R, top + 2, iconRow - 2);
    if (!ds.fc) {
      ctx.font = FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      haloText(ctx, 'Loading forecast…', R.W / 2, top + h / 2, THEME.text2);
    }
    paneTitle(R, top, R.mode === 'daily' && R.span > LONG_VIEW ? 'Daily range · blue: 1-year running mean' : 'Temperature');
  },

  dailyBars(R, hiSegs, loSegs, y) {
    const { ctx } = R;
    // hi and lo segments come from the same chunks, so they pair up index-for-index.
    const pairs = [];
    for (const s of hiSegs) {
      const lo = loSegs.find((l) => l.c === s.c);
      if (lo) pairs.push([s, lo]);
    }
    if (R.dayW >= 2.5) {
      const w = Math.max(1, R.dayW * (R.dayW > 8 ? 0.62 : 0.8));
      for (const [s, l] of pairs) {
        for (let i = s.i0; i < s.i1; i++) {
          const t = s.t[i];
          if (t < R.t0 - DAY || t > R.t1) continue;
          const a = s.v[i], b = l.v[i];
          if (Number.isNaN(a) || Number.isNaN(b)) continue;
          ctx.fillStyle = t >= R.todayStart ? THEME.fc : THEME.past;
          const xc = R.x(t + DAY / 2);
          const ya = y(a), yb = y(b);
          ctx.fillRect(xc - w / 2, ya, w, Math.max(1, yb - ya));
        }
      }
    } else {
      // Many days per pixel: draw the envelope of each pixel column.
      const W = Math.ceil(R.W) + 2;
      const mx = new Float32Array(W).fill(-Infinity), mn = new Float32Array(W).fill(Infinity);
      const fut = new Uint8Array(W);
      for (const [s, l] of pairs) {
        for (let i = s.i0; i < s.i1; i++) {
          const t = s.t[i];
          const px = Math.floor(R.x(t + DAY / 2));
          if (px < 0 || px >= W) continue;
          const a = s.v[i], b = l.v[i];
          if (!Number.isNaN(a) && a > mx[px]) mx[px] = a;
          if (!Number.isNaN(b) && b < mn[px]) mn[px] = b;
          if (t >= R.todayStart) fut[px] = 1;
        }
      }
      ctx.globalAlpha = 0.82;
      for (let px = 0; px < W; px++) {
        if (mx[px] === -Infinity || mn[px] === Infinity) continue;
        ctx.fillStyle = fut[px] ? THEME.fc : THEME.past;
        const ya = y(mx[px]), yb = y(mn[px]);
        ctx.fillRect(px, ya, 1, Math.max(1, yb - ya));
      }
      ctx.globalAlpha = 1;
    }
  },

  // 365-day running mean of the daily mean temperature, to show long-term change.
  runningMean(R, hiSegs, loSegs, y) {
    // Prefix sums over all loaded days, cached until the loaded data changes.
    const all = R.ds.dailySegs('temperature_2m_max', -Infinity, Infinity);
    const sig = all.map((s) => `${s.t[0]}:${s.i1 - s.i0}`).join('|');
    let cache = R.ds._runMean;
    if (!cache || cache.sig !== sig) {
      const ts = [], ms = [];
      const lows = R.ds.dailySegs('temperature_2m_min', -Infinity, Infinity);
      for (const s of all) {
        const l = lows.find((x) => x.c === s.c);
        if (!l) continue;
        for (let i = s.i0; i < s.i1; i++) {
          const a = s.v[i], b = l.v[i];
          if (Number.isNaN(a) || Number.isNaN(b)) continue;
          ts.push(s.t[i]); ms.push((a + b) / 2);
        }
      }
      const pre = new Float64Array(ms.length + 1);
      for (let i = 0; i < ms.length; i++) pre[i + 1] = pre[i] + ms[i];
      cache = R.ds._runMean = { sig, ts: Float64Array.from(ts), pre };
    }
    const { ts, pre } = cache;
    if (ts.length < 365) return;
    const half = 182.5 * DAY;
    const { ctx } = R;
    ctx.save();
    ctx.beginPath();
    let pen = false;
    for (let px = 0; px <= R.W; px += 2) {
      const tc = R.tAt(px);
      const i0 = lowerBound(ts, tc - half), i1 = lowerBound(ts, tc + half);
      if (i1 - i0 < 330) { pen = false; continue; }
      const yy = y((pre[i1] - pre[i0]) / (i1 - i0));
      if (pen) ctx.lineTo(px, yy); else ctx.moveTo(px, yy);
      pen = true;
    }
    ctx.lineJoin = 'round';
    ctx.strokeStyle = THEME.halo; ctx.lineWidth = 5; ctx.stroke();
    ctx.strokeStyle = THEME.trend; ctx.lineWidth = 2.2; ctx.stroke();
    ctx.restore();
  },

  dailyExtremes(R, y, pTop, pBot) {
    const { ctx, ds, U } = R;
    const T = U.temperature;
    ctx.font = FONT_BOLD;
    ctx.textAlign = 'center';
    const boxes = [];
    const place = (x, yy, w, hh) => {
      for (const b of boxes) if (x < b.x + b.w && x + w > b.x && yy < b.y + b.h && yy + hh > b.y) return false;
      boxes.push({ x, y: yy, w, h: hh });
      return true;
    };
    for (const d of R.days) {
      const e = R.zone.addDays(d, 1);
      if (R.x(e) < 0 || R.x(d) > R.W) continue;
      let maxT = 0, maxV = -Infinity, minT = 0, minV = Infinity;
      for (let t = d; t < e; t += HOUR) {
        const v = ds.hourlyAt('temperature_2m', t);
        if (Number.isNaN(v)) continue;
        if (v > maxV) { maxV = v; maxT = t; }
        if (v < minV) { minV = v; minT = t; }
      }
      if (maxV === -Infinity) continue;
      for (const [t, v, above] of [[maxT, maxV, true], [minT, minV, false]]) {
        const px = R.x(t), py = y(v);
        if (px < 12 || px > R.W - 12) continue;
        const color = isFuture(R, t) ? THEME.fc : THEME.past;
        const label = fmt(T, v);
        const sub = hourLabel(R.zone.parts(t).h);
        const w = Math.max(ctx.measureText(label).width, 26);
        const by = above ? py - 30 : py + 6;
        if (by < pTop - 6 || by + 24 > pBot + 8) continue;
        if (!place(px - w / 2, by, w, 24)) continue;
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(px, py, 3, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = THEME.bg; ctx.lineWidth = 1; ctx.stroke();
        ctx.font = FONT_BOLD; ctx.textBaseline = 'top';
        haloText(ctx, label, px, above ? by : by + 12, color);
        ctx.font = FONT_SMALL;
        haloText(ctx, sub, px, above ? by + 12 : by, color);
        ctx.font = FONT_BOLD;
      }
    }
  },

  // Icon row along the top of the temperature graph. Like the original's "tight" layout,
  // hourly icons carry their hour label above them.
  icons(R, y0, rowH) {
    const { ctx, ds } = R;
    if (R.mode === 'hourly') {
      const s = Math.min(34, rowH - 13);
      const hourPx = R.dayW / 24;
      const step = [1, 2, 3, 4, 6, 8, 12, 24].find((n) => n * hourPx >= 31) || 24;
      ctx.font = FONT_SMALL; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      for (const d of R.days) {
        const p = R.zone.parts(d + 12 * HOUR);
        for (let hh = step === 24 ? 12 : 0; hh < 24; hh += step) {
          const t = R.zone.fromLocal(p.y, p.m, p.d, hh);
          const px = R.x(t);
          if (px < 14 || px > R.W - 14) continue;
          const code = ds.hourlyAt('weather_code', t);
          const cc = ds.hourlyAt('cloud_cover', t);
          if (Number.isNaN(code) && Number.isNaN(cc)) continue;
          let isDay = ds.hourlyAt('is_day', t);
          if (Number.isNaN(isDay)) isDay = R.isNight ? !R.isNight(t) : 1;
          const sleet = ds.hourlyAt('snowfall', t) > 0 && ds.hourlyAt('rain', t) > 0;
          ctx.fillStyle = THEME.text2;
          ctx.fillText(uses12h ? hourLabel(hh) : String(hh).padStart(2, '0'), px, y0);
          drawIcon(ctx, Number.isNaN(code) ? null : code, !!isDay, px, y0 + 12 + s / 2, s, cc, { sleet });
        }
      }
    } else if (R.days) {
      const s = Math.min(rowH - 2, R.dayW * 1.05);
      for (const d of R.days) {
        const px = R.x(d + DAY / 2);
        if (px < 8 || px > R.W - 8) continue;
        let code, cc = NaN;
        if (d >= R.todayStart) {
          code = ds.dailyAt('weather_code', d + HOUR);
          cc = ds.dailyAt('cloud_cover_mean', d + HOUR);
        } else {
          cc = ds.dailyAt('cloud_cover_mean', d + HOUR);
          code = codeFromDaily(ds.dailyAt('precipitation_sum', d + HOUR), ds.dailyAt('snowfall_sum', d + HOUR), cc);
        }
        if (Number.isNaN(code)) continue;
        drawIcon(ctx, code, true, px, y0 + s / 2, s, cc);
      }
    }
  },

  readout(R, t) {
    const { ds, U, settings } = R;
    const T = U.temperature;
    const rows = [];
    if (R.mode === 'hourly') {
      const v = ds.hourlyAt('temperature_2m', t);
      const fut = isFuture(R, t);
      if (!Number.isNaN(v)) {
        rows.push({ value: fmt(T, v), label: '', color: fut ? THEME.fc : THEME.past, at: v });
      }
      if (fut && settings.models) rows.push(...modelRows(R, 'temperature_2m', t, (c) => fmt(T, c), modelName));
      const code = ds.hourlyAt('weather_code', t);
      if (!Number.isNaN(code)) rows.push({ value: describe(code), label: '', info: true });
      if (fut && settings.uncertainty) {
        const q = ds.ensAt('temperature_2m', t);
        if (q) {
          rows.push({ value: fmt(T, q.p90), label: 'likely max (all models, 90%)', color: THEME.fc, at: q.p90, kind: 'please' });
          rows.push({ value: fmt(T, q.p10), label: 'likely min (all models, 10%)', color: THEME.fc, at: q.p10, kind: 'please' });
        }
      }
      const f = ds.hourlyAt('apparent_temperature', t);
      // Always labelled, unless it rounds to the same as the actual temperature.
      if (!Number.isNaN(f) && fmt(T, f) !== fmt(T, v)) rows.push({ value: fmt(T, f), label: 'feels like', color: THEME.feels, at: f });
      if (settings.dew) {
        const d = ds.hourlyAt('dew_point_2m', t);
        if (!Number.isNaN(d)) rows.push({ value: fmt(T, d), label: 'dew point', color: THEME.dew, at: d, kind: 'please' });
      }
    } else {
      const a = ds.dailyAt('temperature_2m_max', t), b = ds.dailyAt('temperature_2m_min', t);
      const color = t >= R.todayStart ? THEME.fc : THEME.past;
      if (!Number.isNaN(a)) rows.push({ value: fmt(T, a), label: 'high', color, at: a });
      if (!Number.isNaN(b)) rows.push({ value: fmt(T, b), label: 'low', color, at: b });
    }
    if (ds.climate && ds.climate.hourly && settings.climate && R.mode === 'hourly') {
      const CH = ds.climate.hourly;
      for (const [q, name] of [['p90', '90th %-ile'], ['p75', '75th %-ile'], ['mean', 'mean'], ['p25', '25th %-ile'], ['p10', '10th %-ile']]) {
        const v = climHourAtT(R, CH[q], t);
        rows.push({ value: fmt(T, v), label: `${name} for this time of day`, color: THEME.climLine, at: v, kind: 'please' });
      }
    } else if (ds.climate && settings.climate && R.span <= 3 * 365 * DAY) {
      const C = ds.climate;
      const yrs = `${C.years[0]}–${C.years[1]}`;
      for (const [arr, name] of [[C.hi.p90, '90th %-ile high'], [C.hi.mean, `average high (${yrs})`], [C.lo.mean, `average low (${yrs})`], [C.lo.p10, '10th %-ile low']]) {
        const v = climAtT(R, arr, t);
        rows.push({ value: fmt(T, v), label: name, color: THEME.climLine, at: v, kind: 'please' });
      }
    }
    return rows;
  },
};

// ---------------------------------------------------------------------------------------

export const precipAmtPane = {
  id: 'precipAmt', label: 'Precipitation amount', height: 71, dailyGroups: ['p'],
  draw(R, top, h) {
    const { ctx, ds, U } = R;
    const P = U.precip;
    R.bg(top, h, { grid: true });
    const yT = top + 13, yB = top + h - 2;
    let bars = [];
    if (R.mode === 'hourly') {
      const add = (segs, snowSegs, future) => eachVisible(R, segs, (t, v, i, s) => {
        if (!(v > 0.04)) return;
        const sn = s.c.v.snowfall ? s.c.v.snowfall[i] : 0;
        bars.push({ a: t - HOUR, b: t, v, sn, future });
      });
      add(ds.pastSegs('precipitation', R.t0, R.t1), null, false);
      const fc = ds.fcSeg('precipitation');
      if (fc) add([fc], null, true);
    } else {
      eachVisible(R, ds.dailySegs('precipitation_sum', R.t0, R.t1), (t, v, i, s) => {
        if (!(v > 0.05)) return;
        const sn = s.c.v.snowfall_sum ? s.c.v.snowfall_sum[i] : 0;
        bars.push({ a: t, b: R.zone.addDays(t, 1), v, sn, future: t >= R.todayStart });
      }, DAY);
    }
    let max = R.mode === 'hourly' ? 1 : 5;
    for (const b of bars) max = Math.max(max, b.v);
    const sc = niceScale(0, P.conv(max), 2);
    const yDisp = (d) => yB - d / sc.hi * (yB - yT);
    const y = (mm) => yDisp(P.conv(mm));
    this._y = y;
    yGrid(R, top, h, sc, yDisp, (v) => String(Math.round(v * 100) / 100));
    if (R.mode === 'daily' && R.dayW < 2) {
      // Too dense for bars: per-pixel maxima.
      const W = Math.ceil(R.W) + 1;
      const mx = new Float32Array(W), sn = new Float32Array(W);
      for (const b of bars) {
        const px = Math.floor(R.x((b.a + b.b) / 2));
        if (px < 0 || px >= W) continue;
        if (b.v > mx[px]) { mx[px] = b.v; sn[px] = b.sn; }
      }
      for (let px = 0; px < W; px++) {
        if (!mx[px]) continue;
        ctx.fillStyle = precipColor(mx[px], sn[px], 0.85);
        ctx.fillRect(px, y(mx[px]), 1, yB - y(mx[px]));
      }
    } else {
      for (const b of bars) {
        const xa = R.x(b.a), xb = R.x(b.b);
        const gap = xb - xa > 4 ? 1 : 0;
        ctx.fillStyle = precipColor(b.v, b.sn, b.future ? 0.7 : 0.95);
        const yy = Math.min(yB - 1, y(b.v));
        ctx.fillRect(xa + gap / 2, yy, Math.max(1, xb - xa - gap), yB - yy);
      }
    }
    paneTitle(R, top, `${R.mode === 'hourly' ? 'Precipitation per hour' : 'Precipitation per day'} (${P.label})`);
  },
  readout(R, t) {
    const { ds, U } = R;
    const rows = [];
    if (R.mode === 'hourly') {
      const v = ds.hourlyAt('precipitation', t + HOUR / 2);
      const sn = ds.hourlyAt('snowfall', t + HOUR / 2);
      if (v > 0) rows.push({ value: fmt(U.precip, v), label: '', color: precipColor(v, sn), at: v });
      if (sn > 0) rows.push({ value: fmt(U.snow, sn), label: 'snow', color: THEME.snow, info: true });
    } else {
      const v = ds.dailyAt('precipitation_sum', t), sn = ds.dailyAt('snowfall_sum', t);
      if (v > 0) rows.push({ value: fmt(U.precip, v), label: '', color: precipColor(v, sn), at: v });
      if (sn > 0) rows.push({ value: fmt(U.snow, sn), label: 'snow', color: THEME.snow, info: true });
      if (ds.climate) { const a = climAtT(R, ds.climate.pr, t); rows.push({ value: fmt(U.precip, a), label: 'average per day', at: a, kind: 'please' }); }
    }
    return rows;
  },
};

// ---------------------------------------------------------------------------------------

// Rain totals. Hourly views: a ramp per rain event (see rain.js) with its total on top.
// Daily views: accumulation since 1 January against the average year.
const fmtTotal = (U, mm) => {
  const x = U.precip.conv(mm);
  return x >= 100 ? `${Math.round(x)} ${U.precip.label}` : fmt(U.precip, mm);
};

export const rainTotalPane = {
  id: 'rainTotal', label: 'Rain totals', height: 62, dailyGroups: ['p'],
  draw(R, top, h) {
    R.bg(top, h, { grid: true });
    this._y = null;
    if (R.mode === 'hourly') this.drawEvents(R, top, h);
    else this.drawYears(R, top, h);
  },

  scale(R, top, h, max) {
    const P = R.U.precip;
    const yT = top + 17, yB = top + h - 2;
    const sc = niceScale(0, P.conv(max), 2);
    const yDisp = (d) => yB - d / sc.hi * (yB - yT);
    this._y = (mm) => yDisp(P.conv(mm));
    yGrid(R, top, h, sc, yDisp, (v) => String(Math.round(v * 100) / 100));
    return { y: this._y, yT, yB };
  },

  // Draw labels [{ x, y, text, weight }], heaviest first: above the point, else beside or
  // below it. A label that would overlap another or the pane title in every spot is dropped.
  placeTotals(R, top, title, labels) {
    const { ctx } = R;
    ctx.font = FONT_SMALL;
    const boxes = [{ a: R.W - 8 - ctx.measureText(title).width, b: R.W, y: top + 8 }];
    paneTitle(R, top, title);
    ctx.save();
    ctx.font = FONT_BOLD; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (const l of labels.sort((p, q) => q.weight - p.weight)) {
      const w = ctx.measureText(l.text).width;
      for (const [cx, cy] of [[l.x - w / 2, l.y - 7], [l.x - w - 5, l.y + 1], [l.x + 5, l.y + 5], [l.x - w / 2, l.y + 9]]) {
        const a = Math.max(2, Math.min(R.W - w - 2, cx));
        const y = Math.max(top + 9, cy);
        if (boxes.some((o) => a < o.b + 5 && a + w > o.a - 5 && Math.abs(y - o.y) < 13)) continue;
        boxes.push({ a, b: a + w, y });
        haloText(ctx, l.text, a, y, THEME.text);
        break;
      }
    }
    ctx.restore();
  },

  drawEvents(R, top, h) {
    const { ctx, ds, U } = R;
    const events = rainEvents(ds, R.t0, R.t1);
    const { y, yB } = this.scale(R, top, h, Math.max(4, ...events.map((e) => e.total)));
    const labels = [];
    for (const e of events) {
      // The part already fallen is darker than the forecast part, as on the hourly bars.
      for (const future of [false, true]) {
        const a = future ? Math.max(e.t0, R.nowH) : e.t0;
        const b = future ? e.t1 : Math.min(e.t1, R.nowH);
        if (b <= a) continue;
        const pts = [[a, eventSoFar(e, a)], ...e.pts.filter((p) => p.t > a && p.t <= b).map((p) => [p.t, p.cum])];
        const path = () => { ctx.beginPath(); pts.forEach(([t, c], i) => (i ? ctx.lineTo(R.x(t), y(c)) : ctx.moveTo(R.x(t), y(c)))); };
        path();
        ctx.lineTo(R.x(b), yB); ctx.lineTo(R.x(a), yB); ctx.closePath();
        ctx.fillStyle = precipColor(e.total, e.snow, future ? 0.2 : 0.38);
        ctx.fill();
        path();
        ctx.strokeStyle = precipColor(e.total, e.snow, future ? 0.7 : 1);
        ctx.lineWidth = 1.5; ctx.lineJoin = 'round';
        ctx.stroke();
      }
      // Drizzle stays unlabelled until there's room for it.
      if (e.total < 1 && R.dayW < 200) continue;
      const tl = Math.min(e.t1, R.t1);
      labels.push({ x: R.x(tl), y: y(eventSoFar(e, tl)), text: `${e.partial ? '≥ ' : ''}${fmt(U.precip, e.total)}`, weight: e.total });
    }
    this.placeTotals(R, top, 'Rain total per event', labels);
  },

  drawYears(R, top, h) {
    const { ctx, ds, U } = R;
    const years = yearTotals(ds, R.t0, R.t1);
    const C = showClim(R) ? ds.climate : null;
    let max = 10;
    for (const yr of years) {
      for (const p of yr.pts) if (p.t >= R.t0 && p.t <= R.t1 + DAY) max = Math.max(max, p.cum);
      if (C && yr.end > R.t0) max = Math.max(max, averageSoFar(C, R.zone, Math.min(yr.end, R.t1), yr.year));
    }
    const { y, yB } = this.scale(R, top, h, max);
    const labels = [];
    for (const yr of years) {
      if (C) {
        const pts = [];
        const x1 = Math.min(R.W + 3, R.x(yr.end));
        for (let x = Math.max(-3, R.x(yr.start)); x < x1; x += 3) pts.push({ x, v: averageSoFar(C, R.zone, R.tAt(x), yr.year) });
        pts.push({ x: x1, v: averageSoFar(C, R.zone, R.tAt(x1), yr.year) });
        strokePts(R, pts, y, THEME.climLine, 1.2, [4, 3]);
      }
      if (!yr.pts.length) continue;
      let px = R.x(yr.start), c = 0;
      ctx.beginPath(); ctx.moveTo(px, y(0));
      yr.pts.forEach((p, i) => {
        const x = R.x(p.t);
        c = p.cum;
        if (x - px < 0.5 && i < yr.pts.length - 1) return;
        ctx.lineTo(x, y(c)); px = x;
      });
      ctx.strokeStyle = THEME.rain; ctx.lineWidth = 1.5; ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.lineTo(px, yB); ctx.lineTo(R.x(yr.start), yB); ctx.closePath();
      ctx.fillStyle = precipColor(1, 0, 0.18);
      ctx.fill();
      const last = yr.pts[yr.pts.length - 1];
      if (last.t <= R.t1 && last.t > R.t0) labels.push({ x: R.x(last.t), y: y(last.cum), text: fmtTotal(U, last.cum), weight: last.t });
    }
    this.placeTotals(R, top, `Precipitation since 1 January (${U.precip.label})${C ? ' · dashed: average' : ''}`, labels);
  },

  readout(R, t) {
    const { ds, U, zone } = R;
    const rows = [];
    if (R.mode === 'hourly') {
      const e = rainEvents(ds, t - HOUR, t + HOUR).find((x) => t >= x.t0 && t <= x.t1);
      const d0 = zone.startOfDay(t), d1 = zone.addDays(d0, 1);
      if (e) {
        const color = precipColor(e.total, e.snow);
        const clock = (x) => hourLabel(zone.parts(x).h);
        const long = e.t1 - e.t0 > 18 * HOUR; // clock times alone would be ambiguous
        const when = (x) => (long ? `${DOW_SHORT[zone.parts(x).dow]} ` : '') + clock(x);
        rows.push({
          value: `${e.partial ? '≥ ' : ''}${fmt(U.precip, e.total)}`, color, info: true,
          label: `${when(e.t0)}–${when(e.t1)}, peak ${fmt(U.precip, e.peak)}/h`,
        });
        const now = R.now > e.t0 && R.now < e.t1;
        const cum = eventSoFar(e, now ? R.nowH : t);
        if (now || t < e.t1) rows.push({ value: fmt(U.precip, cum), label: now ? 'so far' : `by ${clock(t)}`, color, at: cum });
      }
      // The calendar day, when it differs from the event under the cursor.
      const day = ds.dailyAt('precipitation_sum', t);
      if (day > 0.05 && !(e && e.t0 >= d0 && e.t1 <= d1 && Math.abs(e.total - day) < 0.05)) {
        rows.push({ value: fmt(U.precip, day), label: `all day ${DOW_SHORT[zone.parts(t).dow]}`, color: THEME.climLine, info: true });
      }
      return rows;
    }
    const yr = yearTotals(ds, t, t)[0];
    const p = yr && yr.pts.find((q) => q.t > t);
    if (!p) return rows;
    const avg = ds.climate ? averageSoFar(ds.climate, zone, t, yr.year) : 0;
    rows.push({
      value: fmtTotal(U, p.cum), color: THEME.rain, at: p.cum,
      label: `since 1 Jan${avg > 0 ? ` · ${Math.round(100 * p.cum / avg)}% of average` : ''}`,
    });
    return rows;
  },
};

// ---------------------------------------------------------------------------------------

export const windPane = {
  id: 'wind', label: 'Wind', height: 86, dailyGroups: ['w'],
  draw(R, top, h) {
    const { ctx, ds, U, settings } = R;
    const Wc = U.wind;
    R.bg(top, h);
    const arrowRow = top + 11;
    const yT = top + 24, yB = top + h - 3;
    const acc = { lo: 0, hi: 15 };
    let past = [], fc = null, gPast = [], gFc = null, daily = [];
    const cmp = [];
    if (R.mode === 'hourly') {
      past = ds.pastSegs('wind_speed_10m', R.t0, R.t1);
      fc = ds.fcSeg('wind_speed_10m');
      gPast = ds.pastSegs('wind_gusts_10m', R.t0, R.t1);
      gFc = ds.fcSeg('wind_gusts_10m');
      for (const s of [...past, fc, ...gPast, gFc]) if (s) rangeOf(R, [s], acc);
      if (settings.uncertainty && ds.band) ensembleRange(R, ds.band.wind_speed_10m, acc, R.nowH - HOUR);
      if (settings.models) for (const m of R.cmpModels) {
        const s = ds.fcSeg('wind_speed_10m', m);
        if (s) { cmp.push([m, s]); rangeOf(R, [s], acc); }
      }
    } else {
      daily = ds.dailySegs('wind_speed_10m_max', R.t0, R.t1);
      rangeOf(R, daily, acc, DAY);
    }
    const sc = niceScale(0, Wc.conv(acc.hi) * 1.05, Math.max(1, (yB - yT) / 22));
    const yDisp = (d) => yB - d / sc.hi * (yB - yT);
    const y = (k) => yDisp(Wc.conv(k));
    this._y = y;
    yGrid(R, top, h, sc, yDisp, (v) => String(v));
    if (R.mode === 'hourly') {
      if (settings.uncertainty && ds.band) ensembleBand(R, ds.band.wind_speed_10m, y, R.nowH - HOUR);
      fillSegs(R, past, y, yB, { color: THEME.typicalFill });
      strokeSegs(R, gPast, y, { color: THEME.pastLight, width: 1, dash: [2, 2] });
      if (gFc) strokeSegs(R, [gFc], y, { color: THEME.fcLight, width: 1, dash: [2, 2] });
      for (const [m, s] of cmp) strokeSegs(R, [s], y, { color: MODEL_COLORS[m], width: 1 });
      strokeSegs(R, past, y, { color: THEME.past, width: 1.4 });
      if (fc) strokeSegs(R, [fc], y, { color: THEME.fc, width: 1.8 });
      // Direction arrows, sized by speed.
      const hourPx = R.dayW / 24;
      const step = [1, 2, 3, 4, 6, 8, 12, 24].find((n) => n * hourPx >= 22) || 24;
      for (const d of R.days || []) {
        const p = R.zone.parts(d + 12 * HOUR);
        for (let hh = 0; hh < 24; hh += step) {
          const t = R.zone.fromLocal(p.y, p.m, p.d, hh);
          const px = R.x(t);
          if (px < 6 || px > R.W - 6) continue;
          const dir = ds.hourlyAt('wind_direction_10m', t), sp = ds.hourlyAt('wind_speed_10m', t);
          if (Number.isNaN(dir) || Number.isNaN(sp)) continue;
          const len = 7 + Math.min(1, sp / 50) * 12;
          arrow(ctx, px, arrowRow, dir, len, isFuture(R, t) ? THEME.fc : THEME.past);
        }
      }
    } else {
      if (ds.climate && showClim(R)) climLine(R, ds.climate.ws, y, THEME.climLine, 1.2);
      const [a, b] = splitAt(daily, R.todayStart);
      if (R.dayW < 1.5) strokePixelMean(R, perPixel(R, a), y, THEME.past, 1.1);
      else strokeSegs(R, a, y, { color: THEME.past, width: 1.2, maxGap: 1.5 * DAY, offset: DAY / 2 });
      strokeSegs(R, b, y, { color: THEME.fc, width: 1.6, maxGap: 1.5 * DAY, offset: DAY / 2 });
      if (R.dayW >= 16) {
        eachVisible(R, ds.dailySegs('wind_direction_10m_dominant', R.t0, R.t1), (t, dir) => {
          if (Number.isNaN(dir)) return;
          arrow(ctx, R.x(t + DAY / 2), arrowRow, dir, Math.min(16, R.dayW * 0.6), t >= R.todayStart ? THEME.fc : THEME.past);
        }, DAY);
      }
    }
    paneTitle(R, top, `${R.mode === 'hourly' ? 'Wind & gusts' : 'Daily max wind'} (${Wc.label})`);
  },
  readout(R, t) {
    const { ds, U, settings } = R;
    const rows = [];
    if (R.mode === 'hourly') {
      const sp = ds.hourlyAt('wind_speed_10m', t), dir = ds.hourlyAt('wind_direction_10m', t);
      const g = ds.hourlyAt('wind_gusts_10m', t);
      const fut = isFuture(R, t);
      if (!Number.isNaN(sp)) rows.push({ value: `${fmt(U.wind, sp)} ${compass(dir)}`, label: '', color: fut ? THEME.fc : THEME.past, at: sp });
      if (!Number.isNaN(g)) rows.push({ value: fmt(U.wind, g), label: 'gusts', color: fut ? THEME.fcLight : THEME.pastLight, at: g, kind: 'please' });
      if (fut && settings.uncertainty) {
        const q = ds.ensAt('wind_speed_10m', t);
        if (q) {
          rows.push({ value: fmt(U.wind, q.p90), label: 'likely max (all models, 90%)', color: THEME.fc, at: q.p90, kind: 'please' });
          rows.push({ value: fmt(U.wind, q.p10), label: 'likely min (all models, 10%)', color: THEME.fc, at: q.p10, kind: 'please' });
        }
      }
      if (fut && settings.models) rows.push(...modelRows(R, 'wind_speed_10m', t, (c) => fmt(U.wind, c), (m) => `${modelShort(m)} wind`));
    } else {
      const sp = ds.dailyAt('wind_speed_10m_max', t), dir = ds.dailyAt('wind_direction_10m_dominant', t);
      if (!Number.isNaN(sp)) rows.push({ value: `${fmt(U.wind, sp)} ${compass(dir)}`, label: 'max', color: t >= R.todayStart ? THEME.fc : THEME.past, at: sp });
      if (ds.climate) { const a = climAtT(R, ds.climate.ws, t); rows.push({ value: fmt(U.wind, a), label: 'typical max wind', color: THEME.climLine, at: a, kind: 'please' }); }
    }
    return rows;
  },
};

// ---------------------------------------------------------------------------------------
// Generic single-measure panes.

function linePane(cfg) {
  return {
    id: cfg.id, label: cfg.label, height: cfg.height || 56, dailyGroups: cfg.groups || [],
    draw(R, top, h) {
      const { ctx, ds, U } = R;
      const conv = U[cfg.kind];
      R.bg(top, h);
      const yT = top + 14, yB = top + h - 4;
      const hourly = R.mode === 'hourly';
      let past = [], fc = null, daily = [];
      const acc = { lo: Infinity, hi: -Infinity };
      if (hourly) {
        past = cfg.fcOnly ? [] : ds.pastSegs(cfg.hourly, R.t0, R.t1);
        fc = ds.fcSeg(cfg.hourly);
        rangeOf(R, past, acc); if (fc) rangeOf(R, [fc], acc);
      } else if (cfg.daily) {
        daily = ds.dailySegs(cfg.daily, R.t0, R.t1);
        rangeOf(R, daily, acc, DAY);
      }
      const C = ds.climate && cfg.clim ? ds.climate[cfg.clim] : null;
      if (C && !hourly) for (let x = 0; x <= R.W; x += R.W / 12) {
        const v = climAt(C, R.zone.leapDoyFrac(R.tAt(x)));
        acc.lo = Math.min(acc.lo, v); acc.hi = Math.max(acc.hi, v);
      }
      let lo, hi;
      if (cfg.fixed) [lo, hi] = cfg.fixed;
      else if (acc.hi >= acc.lo) {
        lo = conv.conv(acc.lo); hi = conv.conv(acc.hi);
        if (cfg.zero) lo = Math.min(0, lo);
        const pad = (hi - lo) * 0.08 || 1;
        lo -= cfg.zero ? 0 : pad; hi += pad;
      } else { lo = 0; hi = 1; }
      const sc = niceScale(lo, hi, Math.max(1, (yB - yT) / 22));
      const yDisp = (d) => yB - (d - lo) / (hi - lo) * (yB - yT);
      const y = (v) => yDisp(conv.conv(v));
      this._y = y;
      yGrid(R, top, h, sc, yDisp, (v) => String(Math.round(v * 100) / 100));
      if (hourly) {
        if (cfg.bars) {
          for (const [segs, color] of [[past, THEME.pastLight], [fc ? [fc] : [], THEME.fcLight]]) {
            eachVisible(R, segs, (t, v) => {
              if (!(v > 0)) return;
              ctx.fillStyle = color;
              const a = R.x(t - HOUR / 2), b = R.x(t + HOUR / 2);
              ctx.fillRect(a + 0.5, y(v), Math.max(1, b - a - 1), yB - y(v));
            });
          }
        } else {
          strokeSegs(R, past, y, { color: THEME.past, width: 1.4 });
          if (fc) strokeSegs(R, [fc], y, { color: THEME.fc, width: 1.7 });
        }
      } else if (cfg.daily) {
        if (C && showClim(R)) climLine(R, C, y, THEME.climLine, 1.2);
        const [a, b] = splitAt(daily, R.todayStart);
        if (R.dayW < 1.5) strokePixelMean(R, perPixel(R, a), y, THEME.past, 1.1);
        else strokeSegs(R, a, y, { color: THEME.past, width: 1.2, maxGap: 1.5 * DAY, offset: DAY / 2 });
        strokeSegs(R, b, y, { color: THEME.fc, width: 1.6, maxGap: 1.5 * DAY, offset: DAY / 2 });
      } else {
        ctx.font = FONT_SMALL; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        haloText(ctx, 'zoom in to see hourly data', R.W / 2, (yT + yB) / 2, THEME.text3);
      }
      paneTitle(R, top, `${cfg.label}${conv.label && conv.label !== '%' ? ` (${conv.label})` : ''}`);
    },
    readout(R, t) {
      const { ds, U } = R;
      const conv = U[cfg.kind];
      const v = R.mode === 'hourly' ? ds.hourlyAt(cfg.hourly, t) : (cfg.daily ? ds.dailyAt(cfg.daily, t) : NaN);
      const rows = [];
      if (!Number.isNaN(v)) rows.push({ value: fmt(conv, v), label: '', color: isFuture(R, t) ? THEME.fc : THEME.past, at: v });
      return rows;
    },
  };
}

export const feelsPane = linePane({ id: 'feels', label: 'Feels like', hourly: 'apparent_temperature', kind: 'temperature' });
export const humidityPane = linePane({ id: 'humidity', label: 'Relative humidity', readLabel: 'humidity', hourly: 'relative_humidity_2m', daily: 'relative_humidity_2m_mean', kind: 'percent', fixed: [0, 100], clim: 'rh', groups: ['o'] });
export const pressurePane = linePane({ id: 'pressure', label: 'Pressure', hourly: 'pressure_msl', daily: 'pressure_msl_mean', kind: 'pressure', clim: 'p', groups: ['o'] });
export const uvPane = linePane({ id: 'uv', label: 'UV index', hourly: 'uv_index', kind: 'none', fcOnly: true, bars: true, zero: true });
export const visibilityPane = linePane({ id: 'visibility', label: 'Visibility', hourly: 'visibility', kind: 'distance', fcOnly: true, zero: true });
export const snowDepthPane = linePane({ id: 'snowDepth', label: 'Snow depth', hourly: 'snow_depth', kind: 'snowDepth', zero: true });

export const cloudLayersPane = {
  id: 'cloudLayers', label: 'Cloud layers', height: 46,
  draw(R, top, h) {
    const { ctx, ds } = R;
    R.bg(top, h, { nights: false });
    const rows = [['cloud_cover_high', 'high'], ['cloud_cover_mid', 'mid'], ['cloud_cover_low', 'low']];
    const rh = (h - 14) / 3;
    rows.forEach(([name, label], k) => {
      const y0 = top + 13 + k * rh;
      if (R.mode === 'hourly') {
        const segs = [...ds.pastSegs(name, R.t0, R.t1), ds.fcSeg(name)];
        eachVisible(R, segs, (t, v) => {
          if (THEME.dark) {
            // Sky colours as in the strip above: grey bars alone look like clear patches.
            if (Number.isNaN(v)) return;
            ctx.fillStyle = skyColor(v, R.isNight ? R.isNight(t - HOUR / 2) : false);
          } else {
            if (!(v > 2)) return;
            ctx.fillStyle = `rgba(${THEME.cloudBar},${Math.min(1, v / 100) * 0.85})`;
          }
          const a = R.x(t - HOUR), b = R.x(t);
          ctx.fillRect(Math.floor(a), y0 + 1, Math.ceil(b - a), rh - 2);
        });
      }
      ctx.font = FONT_SMALL; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      haloText(ctx, label, 3, y0 + rh / 2, THEME.text3);
    });
    if (R.mode !== 'hourly') {
      ctx.font = FONT_SMALL; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      haloText(ctx, 'zoom in to see hourly data', R.W / 2, top + h / 2 + 6, THEME.text3);
    }
    paneTitle(R, top, 'Cloud layers');
  },
  readout(R, t) {
    if (R.mode !== 'hourly') return [];
    const { ds } = R;
    const parts = [['cloud_cover_low', 'low'], ['cloud_cover_mid', 'mid'], ['cloud_cover_high', 'high']]
      .map(([n, l]) => [ds.hourlyAt(n, t), l]).filter(([v]) => !Number.isNaN(v));
    if (!parts.length) return [];
    return [{ value: parts.map(([v]) => `${Math.round(v)}%`).join(' / '), label: 'low / mid / high', info: true }];
  },
};

export const OPTIONAL_PANES = [
  { pane: skyPane, name: 'Sky (cloud cover)' },
  { pane: cloudLayersPane, name: 'Cloud layers' },
  { pane: tempPane, name: 'Temperature', fixed: true },
  { pane: precipAmtPane, name: 'Precipitation amount' },
  { pane: rainTotalPane, name: 'Rain totals' },
  { pane: precipProbPane, name: 'Precipitation probability' },
  { pane: windPane, name: 'Wind' },
  { pane: humidityPane, name: 'Humidity' },
  { pane: pressurePane, name: 'Pressure' },
  { pane: uvPane, name: 'UV index' },
  { pane: visibilityPane, name: 'Visibility' },
  { pane: snowDepthPane, name: 'Snow depth' },
];

export const DEFAULT_PANES = {
  sky: true, precipProb: true, temp: true, precipAmt: true, rainTotal: true, wind: true,
  humidity: false, pressure: false, cloudLayers: true, uv: true,
  visibility: false, snowDepth: false,
};
