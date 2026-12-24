// The zoomable time-series graph: a stack of panes sharing one time axis.
// Pan with drag, zoom with wheel/pinch/double-click, crosshair readout on hover/tap.

import { HOUR, DAY, DOW_SHORT, DOW_LONG, MON_SHORT, MON_LONG, hourLabel, uses12h, formatDate } from './tz.js';
import { sunTimes } from './sun.js';
import { nowHour } from './data.js';

export const MIN_T = Date.UTC(1940, 0, 1);
export const HOURLY_MAX_SPAN = 21 * DAY;

const LIGHT = {
  dark: false,
  bg: '#ffffff',
  headerBg: '#f4f6f9',
  todayHeader: '#e6e0f5',
  today: 'rgba(118, 92, 196, 0.065)',
  night: 'rgba(36, 56, 104, 0.075)',
  grid: 'rgba(0, 0, 0, 0.065)',
  gridStrong: 'rgba(0, 0, 0, 0.17)',
  text: '#1f2328',
  text2: '#5c6670',
  text3: '#8b949e',
  sep: '#c5ced8',
  past: '#1d1d1d',
  fc: '#d22f2c',
  fcLight: 'rgba(210, 47, 44, 0.45)',
  climOuter: '#eeeeee',
  climMid: '#e0e0e0',
  climInner: '#cfcfcf',
  climLine: '#9f9f9f',
  freezing: '#4b93d1',
  now: '#ef8a00',
  precipLine: '#2e8540',
  precipFill: 'rgba(76, 175, 80, 0.30)',
  precipPast: '76, 175, 80',
  rain: '#2f73c9',
  snow: '#8f7fd6',
  mixed: '#5d93b5',
  dew: '#3f9161',
  feels: '#8e44ad',
  fcBand: 'rgba(210, 47, 44, 0.13)',
  fcBandInner: 'rgba(210, 47, 44, 0.16)',
  crosshair: 'rgba(0, 0, 0, 0.45)',
  todayText: '#3d2c78',
  halo: 'rgba(255, 255, 255, 0.85)',
  labelBg: 'rgba(255, 255, 255, 0.94)',
  timePill: '#33475e',
  skyEmpty: '#f1f3f5',
  typicalFill: 'rgba(0, 0, 0, 0.07)',
  pastLight: 'rgba(0, 0, 0, 0.45)',
  trend: '#1c6fd6',
  cloudBar: '110, 118, 130',
  rainRgb: [47, 115, 201], mixedRgb: [93, 147, 181], snowRgb: [143, 127, 214],
};

const DARK = {
  dark: true,
  bg: '#12171d',
  headerBg: '#1a2129',
  todayHeader: '#2f2a4a',
  today: 'rgba(150, 126, 232, 0.10)',
  night: 'rgba(0, 0, 0, 0.30)',
  grid: 'rgba(255, 255, 255, 0.07)',
  gridStrong: 'rgba(255, 255, 255, 0.19)',
  text: '#e3e8ed',
  text2: '#a8b3be',
  text3: '#8a96a2',
  sep: '#303a45',
  past: '#e6e6e6',
  fc: '#ff6b63',
  fcLight: 'rgba(255, 107, 99, 0.5)',
  climOuter: '#1f262d',
  climMid: '#2a323a',
  climInner: '#39424c',
  climLine: '#7d8791',
  freezing: '#5fa8e6',
  now: '#ffa01f',
  precipLine: '#5cc274',
  precipFill: 'rgba(92, 194, 116, 0.28)',
  precipPast: '86, 184, 108',
  rain: '#5a9df0',
  snow: '#a99bf0',
  mixed: '#7ab0d2',
  dew: '#58b582',
  feels: '#c08ae0',
  fcBand: 'rgba(255, 107, 99, 0.15)',
  fcBandInner: 'rgba(255, 107, 99, 0.18)',
  crosshair: 'rgba(255, 255, 255, 0.5)',
  todayText: '#cfc4ff',
  halo: 'rgba(18, 23, 29, 0.85)',
  labelBg: 'rgba(28, 35, 43, 0.95)',
  timePill: '#4a637f',
  skyEmpty: '#1a2129',
  typicalFill: 'rgba(255, 255, 255, 0.08)',
  pastLight: 'rgba(255, 255, 255, 0.5)',
  trend: '#5a9df0',
  rainRgb: [90, 157, 240], mixedRgb: [122, 176, 210], snowRgb: [169, 155, 240],
};

// The palette in use. Panes read it as they draw, so switching only needs a redraw.
export const THEME = { ...LIGHT };

// Categorical slots (fixed order, colour follows the model; the selected model is drawn
// in the "forecast red" role instead).
const MODEL_LIGHT = {
  best_match: '#6b6b6b',
  ecmwf_ifs025: '#257de0',
  gfs_seamless: '#f47230',
  icon_seamless: '#00b894',
  ukmo_seamless: '#f2a600',
  meteofrance_seamless: '#ee7fac',
  gem_seamless: '#008a17',
  jma_seamless: '#6a4ce2',
};
const MODEL_DARK = { ...MODEL_LIGHT, best_match: '#a5a5a5', ecmwf_ifs025: '#4f9cf0', gem_seamless: '#3fb055', jma_seamless: '#9a83f5' };
export const MODEL_COLORS = { ...MODEL_LIGHT };

export function setPalette(dark) {
  Object.assign(THEME, dark ? DARK : LIGHT);
  Object.assign(MODEL_COLORS, dark ? MODEL_DARK : MODEL_LIGHT);
}

export const FONT = '11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const FONT_SMALL = '10px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const FONT_BOLD = '600 11px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

export function niceStep(range, n) {
  const raw = range / Math.max(1, n);
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}

export function niceScale(lo, hi, n) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
  if (hi - lo < 1e-9) { lo -= 0.5; hi += 0.5; }
  const step = niceStep(hi - lo, n);
  return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step };
}

// ---- drawing helpers used by panes ------------------------------------------------------

// Polyline through segments. y(v) maps a raw value to a pixel. Breaks at NaN and at time
// gaps longer than maxGap. Segments that abut are joined.
export function strokeSegs(R, segs, y, { color, width = 1.5, dash = null, maxGap = 2.5 * HOUR, offset = 0 } = {}) {
  const { ctx } = R;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  let pen = false, lastT = -Infinity;
  for (const s of segs) {
    if (!s) continue;
    const { t, v } = s;
    for (let i = s.i0; i < s.i1; i++) {
      const val = v[i];
      if (Number.isNaN(val)) { pen = false; continue; }
      const tt = t[i] + offset;
      const px = R.x(tt), py = y(val);
      if (pen && tt - lastT <= maxGap) ctx.lineTo(px, py); else ctx.moveTo(px, py);
      pen = true; lastT = tt;
    }
  }
  ctx.stroke();
  ctx.restore();
}

// Filled area between y(v) and a baseline pixel row.
export function fillSegs(R, segs, y, base, { color, maxGap = 2.5 * HOUR, step = false, offset = 0 } = {}) {
  const { ctx } = R;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  let open = false, lastT = -Infinity, lastX = 0, lastY = 0;
  const close = () => { if (open) { ctx.lineTo(lastX, base); ctx.closePath(); open = false; } };
  for (const s of segs) {
    if (!s) continue;
    const { t, v } = s;
    for (let i = s.i0; i < s.i1; i++) {
      const val = v[i];
      if (Number.isNaN(val)) { close(); continue; }
      const tt = t[i] + offset;
      const px = R.x(tt), py = y(val);
      if (!open || tt - lastT > maxGap) {
        close();
        ctx.moveTo(px, base); ctx.lineTo(px, py); open = true;
      } else if (step) {
        ctx.lineTo(px, lastY); ctx.lineTo(px, py);
      } else ctx.lineTo(px, py);
      lastT = tt; lastX = px; lastY = py;
    }
  }
  close();
  ctx.fill();
  ctx.restore();
}

// Visit visible points of segments: fn(t, v, i, seg).
export function eachVisible(R, segs, fn, pad = HOUR) {
  for (const s of segs) {
    if (!s) continue;
    for (let i = s.i0; i < s.i1; i++) {
      const t = s.t[i];
      if (t < R.t0 - pad || t > R.t1 + pad) continue;
      fn(t, s.v[i], i, s);
    }
  }
}

export function rangeOf(R, segs, acc = { lo: Infinity, hi: -Infinity }, pad = HOUR) {
  eachVisible(R, segs, (t, v) => {
    if (Number.isNaN(v)) return;
    if (v < acc.lo) acc.lo = v;
    if (v > acc.hi) acc.hi = v;
  }, pad);
  return acc;
}

export function haloText(ctx, text, x, y, color = THEME.text2, halo = THEME.halo) {
  ctx.save();
  ctx.lineWidth = 3;
  ctx.strokeStyle = halo;
  ctx.lineJoin = 'round';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

// Horizontal gridlines with labels at the left edge, in display units.
export function yGrid(R, top, h, scale, yDisp, label) {
  const { ctx } = R;
  ctx.save();
  ctx.font = FONT_SMALL;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.strokeStyle = THEME.grid;
  ctx.lineWidth = 1;
  for (let v = scale.lo; v <= scale.hi + scale.step * 0.01; v += scale.step) {
    const py = Math.round(yDisp(v)) + 0.5;
    if (py < top + 2 || py > top + h - 2) continue;
    ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(R.W, py); ctx.stroke();
    if (py > top + 7 && py < top + h - 6) haloText(ctx, label(v), 3, py, THEME.text3);
  }
  ctx.restore();
}

export function paneTitle(R, top, text) {
  const { ctx } = R;
  ctx.save();
  ctx.font = FONT_SMALL;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  haloText(ctx, text, R.W - 4, top + 3, THEME.text3);
  ctx.restore();
}

export function arrow(ctx, x, y, dirDeg, len, color, width = 1.4) {
  // Meteorological direction is where wind comes FROM; arrows point where it goes.
  const a = (dirDeg + 180) * Math.PI / 180;
  const dx = Math.sin(a), dy = -Math.cos(a);
  const x0 = x - dx * len / 2, y0 = y - dy * len / 2, x1 = x + dx * len / 2, y1 = y + dy * len / 2;
  const head = Math.min(5, len * 0.45);
  ctx.save();
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1 - dx * head * 0.6, y1 - dy * head * 0.6); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x1 - dx * head - dy * head * 0.55, y1 - dy * head + dx * head * 0.55);
  ctx.lineTo(x1 - dx * head + dy * head * 0.55, y1 - dy * head - dx * head * 0.55);
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

// ---- ticks ------------------------------------------------------------------------------

const STEPS = [
  ['h', 1], ['h', 2], ['h', 3], ['h', 6], ['h', 12], ['d', 1], ['d', 2], ['w', 1],
  ['m', 1], ['m', 2], ['m', 3], ['m', 6], ['y', 1], ['y', 2], ['y', 5], ['y', 10], ['y', 20],
];
const UNIT_MS = { h: HOUR, d: DAY, w: 7 * DAY, m: 30.44 * DAY, y: 365.25 * DAY };
const MIN_PX = { h: uses12h ? 30 : 38, d: 46, w: 52, m: 34, y: 38 };

function computeTicks(zone, t0, t1, W) {
  const pxPerMs = W / (t1 - t0);
  const [u, n] = STEPS.find(([uu, nn]) => UNIT_MS[uu] * nn * pxPerMs >= MIN_PX[uu]) || STEPS[STEPS.length - 1];
  const ticks = [];
  const dayPx = DAY * pxPerMs;
  if (u === 'h') {
    for (let d = zone.startOfDay(t0); d <= t1; d = zone.addDays(d, 1)) {
      const p = zone.parts(d + 12 * HOUR);
      for (let h = 0; h < 24; h += n) {
        const t = zone.fromLocal(p.y, p.m, p.d, h);
        if (t < t0 - 2 * HOUR || t > t1 + 2 * HOUR) continue;
        ticks.push(h === 0
          ? { t, label: dayPx > 90 ? `${DOW_SHORT[p.dow]} ${p.d}` : `${p.d}`, strong: true }
          : { t, label: hourLabel(h) });
      }
    }
  } else if (u === 'd' || u === 'w') {
    for (let d = zone.startOfDay(t0); d <= t1 + DAY; d = zone.addDays(d, 1)) {
      const p = zone.parts(d + 12 * HOUR);
      if (u === 'd' && n === 2 && p.d % 2 === 0 && p.d !== 1) continue;
      if (u === 'w' && p.dow !== 1 && p.d !== 1) continue;
      if (u === 'w' && p.d !== 1 && p.d < 4 && p.dow === 1) continue; // avoid crowding month starts
      const label = p.d === 1 ? MON_SHORT[p.m] : (u === 'd' && dayPx > 70 ? `${DOW_SHORT[p.dow]} ${p.d}` : `${p.d}`);
      ticks.push({ t: d, label, strong: p.d === 1 });
    }
  } else if (u === 'm') {
    const p0 = zone.parts(t0);
    for (let y = p0.y, m = p0.m; ; m++) {
      const t = zone.fromLocal(y, m, 1);
      if (t > t1 + 31 * DAY) break;
      const p = zone.parts(t + 12 * HOUR);
      if (p.m % n !== 0) continue;
      ticks.push({ t, label: p.m === 0 ? String(p.y) : MON_SHORT[p.m], strong: p.m === 0 });
    }
  } else {
    const y0 = zone.parts(t0).y, y1 = zone.parts(t1).y + 1;
    for (let y = Math.floor(y0 / n) * n; y <= y1; y += n) {
      ticks.push({ t: zone.fromLocal(y, 0, 1), label: String(y), strong: y % (n * 5) === 0 });
    }
  }
  return { unit: u, n, ticks };
}

// Large period labels for the header band.
function computePeriods(zone, t0, t1, unit) {
  const periods = [];
  const today = zone.startOfDay(Date.now());
  if (unit === 'h') {
    for (let d = zone.startOfDay(t0); d < t1; d = zone.addDays(d, 1)) {
      const e = zone.addDays(d, 1);
      const p = zone.parts(d + 12 * HOUR);
      const rel = Math.round((d - today) / DAY);
      const name = rel === 0 ? 'Today' : rel === 1 ? 'Tomorrow' : rel === -1 ? 'Yesterday' : DOW_LONG[p.dow];
      periods.push({
        t0: d, t1: e, today: rel === 0,
        labels: [`${name}, ${p.d} ${MON_SHORT[p.m]}${rel < -300 || rel > 300 ? ' ' + p.y : ''}`, `${name} ${p.d}`, rel === 0 ? 'Today' : DOW_SHORT[p.dow], ''],
      });
    }
  } else if (unit === 'd' || unit === 'w') {
    const p0 = zone.parts(t0);
    for (let y = p0.y, m = p0.m; ; m++) {
      const s = zone.fromLocal(y, m, 1);
      if (s >= t1) break;
      const e = zone.fromLocal(y, m + 1, 1);
      const p = zone.parts(s + 12 * HOUR);
      periods.push({ t0: s, t1: e, labels: [`${MON_LONG[p.m]} ${p.y}`, `${MON_SHORT[p.m]} ${p.y}`, MON_SHORT[p.m], ''] });
    }
  } else if (unit === 'm') {
    for (let y = zone.parts(t0).y; ; y++) {
      const s = zone.fromLocal(y, 0, 1);
      if (s >= t1) break;
      periods.push({ t0: s, t1: zone.fromLocal(y + 1, 0, 1), labels: [String(y), `'${String(y).slice(2)}`, ''] });
    }
  } else {
    for (let y = Math.floor(zone.parts(t0).y / 10) * 10; ; y += 10) {
      const s = zone.fromLocal(y, 0, 1);
      if (s >= t1) break;
      periods.push({ t0: s, t1: zone.fromLocal(y + 10, 0, 1), labels: [`${y}s`, ''] });
    }
  }
  return periods;
}

// ---- the Graph --------------------------------------------------------------------------

export class Graph {
  constructor(el, { onViewChange, getPanes, getContext, getHeight, onResizePane, canTouchResize } = {}) {
    this.el = el;
    this.canvas = document.createElement('canvas');
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('aria-label', 'Weather graph. Drag to pan, scroll or pinch to zoom.');
    el.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.tip = document.createElement('div');
    this.tip.className = 'graph-tip';
    this.tip.hidden = true;
    el.appendChild(this.tip);
    this.status = document.createElement('div');
    this.status.className = 'graph-status';
    el.appendChild(this.status);
    this.onViewChange = onViewChange || (() => {});
    this.getPanes = getPanes;
    this.getHeight = getHeight || ((p) => p.height);
    this.onResizePane = onResizePane || (() => {});
    this.canTouchResize = canTouchResize || (() => true);
    this.getContext = getContext;
    const now = Date.now();
    this.view = { t0: now - DAY, t1: now + 6 * DAY };
    this.hoverX = null;
    this.W = 0; this.H = 0;
    this.ds = null;
    new ResizeObserver(() => this.resize()).observe(el);
    this.bindEvents();
    this.resize();
  }

  setDataset(ds) { this.ds = ds; this.requestDraw(); }

  resize() {
    const r = this.el.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.W = Math.max(50, Math.round(r.width));
    this.H = Math.max(50, Math.round(r.height));
    this.dpr = dpr;
    this.canvas.width = Math.round(this.W * dpr);
    this.canvas.height = Math.round(this.H * dpr);
    this.canvas.style.width = this.W + 'px';
    this.canvas.style.height = this.H + 'px';
    this.requestDraw();
  }

  get mode() { return this.view.t1 - this.view.t0 <= HOURLY_MAX_SPAN ? 'hourly' : 'daily'; }

  x(t) { return (t - this.view.t0) * this.W / (this.view.t1 - this.view.t0); }
  tAt(x) { return this.view.t0 + x * (this.view.t1 - this.view.t0) / this.W; }

  bounds() {
    const max = Date.now() + 400 * DAY;
    return { min: MIN_T, max };
  }

  setView(t0, t1, { notify = true } = {}) {
    const { min, max } = this.bounds();
    let span = Math.min(Math.max(t1 - t0, 6 * HOUR), max - min);
    if (t0 < min) t0 = min;
    if (t0 + span > max) t0 = max - span;
    this.view = { t0, t1: t0 + span };
    this.requestDraw();
    if (notify) this.onViewChange(this.view, this.mode);
  }

  zoomAround(x, factor) {
    const tc = this.tAt(x);
    const span = (this.view.t1 - this.view.t0) * factor;
    const t0 = tc - (x / this.W) * span;
    this.setView(t0, t0 + span);
  }

  // Smoothly animate to a target view.
  animateTo(t0, t1, ms = 450) {
    this.stopInertia();
    const a = { ...this.view };
    const start = performance.now();
    // Interpolate in log-span space so big zooms feel even.
    const la = Math.log(a.t1 - a.t0), lb = Math.log(t1 - t0);
    const ca = (a.t0 + a.t1) / 2, cb = (t0 + t1) / 2;
    const step = (now) => {
      const k = Math.min(1, (now - start) / ms);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      const span = Math.exp(la + (lb - la) * e);
      const c = ca + (cb - ca) * e;
      this.setView(c - span / 2, c + span / 2, { notify: k === 1 });
      if (k < 1) this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }

  stopInertia() {
    if (this.anim) cancelAnimationFrame(this.anim);
    this.anim = 0;
  }

  bindEvents() {
    const c = this.canvas;
    c.style.touchAction = 'none';
    const pointers = new Map();
    const pos = (e) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const startPan = (x) => {
      this.gesture = { kind: 'pan', x0: x, t0: this.view.t0, t1: this.view.t1, moved: false,
        start: performance.now(), samples: [{ x, at: performance.now() }] };
    };
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      try { c.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      const p = pos(e);
      pointers.set(e.pointerId, p);
      this.stopInertia();
      const canResize = e.pointerType === 'mouse' || this.canTouchResize();
      const sep = pointers.size === 1 && canResize && this.separatorAt(p.y, e.pointerType === 'mouse' ? 4 : 10);
      if (sep) {
        this.gesture = { kind: 'resize', y0: p.y, a: sep.a, b: sep.b, ha: sep.a.h, hb: sep.b.h, type: e.pointerType };
      } else if (pointers.size === 1) {
        startPan(p.x);
        this.gesture.type = e.pointerType;
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const cx = (a.x + b.x) / 2;
        this.gesture = { kind: 'pinch', d0: Math.max(20, Math.abs(a.x - b.x)), tc: this.tAt(cx),
          span0: this.view.t1 - this.view.t0, moved: true };
      }
    });
    c.addEventListener('pointermove', (e) => {
      const p = pos(e);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
      const g = this.gesture;
      if (g && g.kind === 'resize') {
        const dy = p.y - g.y0;
        const clamp = (v) => Math.max(24, Math.min(600, Math.round(v)));
        const A = g.a.pane, B = g.b.pane;
        // Fixed panes on either side trade height; the flexible temperature pane absorbs
        // whatever is left.
        if (!A.flex) this.onResizePane(A.id, clamp(g.ha + dy));
        if (!B.chrome && !B.flex) this.onResizePane(B.id, clamp(g.hb - dy));
        this.requestDraw();
        return;
      }
      if (!g && e.pointerType === 'mouse') c.style.cursor = this.separatorAt(p.y, 4) ? 'row-resize' : '';
      if (g && g.kind === 'pan' && pointers.size === 1) {
        const dx = p.x - g.x0;
        if (Math.abs(dx) > 4) g.moved = true;
        if (g.moved) {
          const shift = -dx * (g.t1 - g.t0) / this.W;
          this.setView(g.t0 + shift, g.t1 + shift);
          const now = performance.now();
          g.samples.push({ x: p.x, at: now });
          while (g.samples.length > 2 && now - g.samples[0].at > 120) g.samples.shift();
          if (g.type !== 'mouse') this.hoverX = null;
        }
        if (g.type === 'mouse') { this.hoverX = p.x; this.hoverY = p.y; this.requestDraw(); }
      } else if (g && g.kind === 'pinch' && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        const d = Math.max(20, Math.abs(a.x - b.x));
        const cx = (a.x + b.x) / 2;
        const span = g.span0 * g.d0 / d;
        const t0 = g.tc - (cx / this.W) * span;
        this.setView(t0, t0 + span);
      } else if (e.pointerType === 'mouse') {
        this.hoverX = p.x;
        this.hoverY = p.y;
        this.requestDraw();
      }
    });
    const end = (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      const g = this.gesture;
      if (g && g.kind === 'pinch') {
        if (pointers.size === 1) startPan([...pointers.values()][0].x);
        else this.gesture = null;
        return;
      }
      this.gesture = null;
      if (!g) return;
      if (g.kind === 'resize') return;
      if (!g.moved && performance.now() - g.start < 500 && g.type !== 'mouse') {
        const p = pos(e);
        const same = this.hoverX != null && Math.abs(this.hoverX - p.x) < 8 && Math.abs((this.hoverY ?? -99) - p.y) < 8;
        this.hoverX = same ? null : p.x;
        this.hoverY = same ? null : p.y;
        this.requestDraw();
        return;
      }
      if (g.moved && g.samples.length >= 2 && e.type === 'pointerup') {
        const a = g.samples[0], b = g.samples[g.samples.length - 1];
        const dt = b.at - a.at;
        if (dt > 0 && performance.now() - b.at < 80) this.inertia((b.x - a.x) / dt);
      }
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !this.gesture) { this.hoverX = null; this.requestDraw(); }
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = pos(e);
      const scale = e.deltaMode === 1 ? 30 : e.deltaMode === 2 ? 300 : 1;
      const dx = e.deltaX * scale, dy = e.deltaY * scale;
      if (Math.abs(dx) > Math.abs(dy) || e.shiftKey) {
        const d = Math.abs(dx) > Math.abs(dy) ? dx : dy;
        const shift = d * (this.view.t1 - this.view.t0) / this.W;
        this.setView(this.view.t0 + shift, this.view.t1 + shift);
      } else {
        this.zoomAround(p.x, Math.exp(Math.max(-1, Math.min(1, dy * 0.0018))));
      }
      if (e.pointerType !== 'touch') { this.hoverX = p.x; this.hoverY = p.y; }
    }, { passive: false });
    c.addEventListener('dblclick', (e) => {
      const p = pos(e);
      const span = (this.view.t1 - this.view.t0) * (e.shiftKey ? 2 : 0.5);
      const tc = this.tAt(p.x);
      this.animateTo(tc - (p.x / this.W) * span, tc - (p.x / this.W) * span + span, 300);
    });
    c.addEventListener('keydown', (e) => {
      const span = this.view.t1 - this.view.t0;
      const k = e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight') {
        const s = (k === 'ArrowLeft' ? -1 : 1) * span * (e.shiftKey ? 0.8 : 0.2);
        this.animateTo(this.view.t0 + s, this.view.t1 + s, 200);
      } else if (k === '+' || k === '=' || k === '-' || k === '_') {
        const f = (k === '-' || k === '_') ? 1.6 : 1 / 1.6;
        const c0 = (this.view.t0 + this.view.t1) / 2;
        this.animateTo(c0 - span * f / 2, c0 + span * f / 2, 200);
      } else return;
      e.preventDefault();
    });
  }

  inertia(v) { // v in px/ms
    let last = performance.now();
    const step = (now) => {
      const dt = Math.min(40, now - last);
      last = now;
      v *= Math.pow(0.994, dt);
      if (Math.abs(v) < 0.03) { this.anim = 0; this.onViewChange(this.view, this.mode); return; }
      const shift = -v * dt * (this.view.t1 - this.view.t0) / this.W;
      this.setView(this.view.t0 + shift, this.view.t1 + shift, { notify: false });
      this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }

  requestDraw() {
    if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  layout(panes) {
    const hOf = (p) => (p.rigid ? p.height : this.getHeight(p));
    const fixed = panes.filter((p) => !p.flex);
    const flex = panes.filter((p) => p.flex);
    const fixedH = fixed.reduce((a, p) => a + hOf(p), 0);
    const minFlex = 130;
    let scale = 1;
    const avail = this.H - fixedH;
    if (avail < minFlex * flex.length) {
      const shrinkable = fixed.filter((p) => !p.rigid).reduce((a, p) => a + hOf(p), 0);
      const need = minFlex * flex.length - avail;
      scale = Math.max(0.45, 1 - need / Math.max(1, shrinkable));
    }
    let y = 0;
    const out = [];
    const rigidH = fixed.filter((p) => p.rigid).reduce((a, p) => a + p.height, 0);
    const fixedScaled = rigidH + (fixedH - rigidH) * scale;
    const flexH = Math.max(60, (this.H - fixedScaled) / Math.max(1, flex.length));
    for (const p of panes) {
      const h = Math.round(p.flex ? flexH : (p.rigid ? p.height : hOf(p) * scale));
      out.push({ pane: p, top: y, h });
      y += h;
    }
    return out;
  }

  // The border under a pane that can be dragged to resize, near pixel row y.
  separatorAt(y, slop) {
    const lay = this.lastLayout || [];
    for (let i = 0; i < lay.length - 1; i++) {
      const a = lay[i], b = lay[i + 1];
      if (a.pane.chrome) continue;
      const sy = a.top + a.h;
      if (Math.abs(y - sy) > slop) continue;
      // Something on either side must be resizable (the flex pane absorbs the change).
      if (a.pane.flex && (b.pane.chrome || b.pane.flex)) continue;
      return { a, b };
    }
    return null;
  }

  renderContext() {
    const ds = this.ds;
    const zone = ds.zone;
    const { t0, t1 } = this.view;
    const span = t1 - t0;
    const R = {
      ctx: this.ctx, W: this.W, H: this.H, t0, t1, span, ds, zone,
      x: (t) => (t - t0) * this.W / span,
      tAt: (x) => t0 + x * span / this.W,
      dayW: DAY * this.W / span,
      mode: this.mode,
      now: Date.now(),
      nowH: nowHour(),
      ...this.getContext(),
    };
    R.todayStart = zone.startOfDay(R.now);
    R.tomorrowStart = zone.addDays(R.todayStart, 1);
    R.ticks = computeTicks(zone, t0, t1, this.W);
    R.periods = computePeriods(zone, t0, t1, R.ticks.unit);
    if (R.dayW >= 4) {
      R.days = [];
      for (let d = zone.startOfDay(t0 - DAY); d <= t1; d = zone.addDays(d, 1)) R.days.push(d);
    }
    if (R.dayW >= 25 && R.days) {
      R.nights = [];
      let prevSet = null;
      for (const d of R.days) {
        const s = sunTimes(d + 12 * HOUR, ds.loc.lat, ds.loc.lon);
        if (s.polarNight) { R.nights.push([d, zone.addDays(d, 1)]); prevSet = null; continue; }
        if (s.polarDay) { prevSet = null; continue; }
        R.nights.push([prevSet ?? d, s.rise]);
        prevSet = s.set;
      }
      if (prevSet) R.nights.push([prevSet, prevSet + DAY]);
      R.isNight = (t) => R.nights.some(([a, b]) => t >= a && t < b);
    }
    return R;
  }

  drawBackground(R, top, h, { nights = true, grid = true } = {}) {
    const { ctx } = R;
    // Today tint
    if (R.dayW >= 8) {
      const a = R.x(R.todayStart), b = R.x(R.tomorrowStart);
      if (b > 0 && a < R.W) { ctx.fillStyle = THEME.today; ctx.fillRect(a, top, b - a, h); }
    }
    if (nights && R.nights) {
      ctx.fillStyle = THEME.night;
      for (const [a, b] of R.nights) {
        const xa = R.x(a), xb = R.x(b);
        if (xb < 0 || xa > R.W) continue;
        ctx.fillRect(xa, top, xb - xa, h);
      }
    }
    if (grid) {
      ctx.lineWidth = 1;
      for (const tk of R.ticks.ticks) {
        const px = Math.round(R.x(tk.t)) + 0.5;
        if (px < 0 || px > R.W) continue;
        ctx.strokeStyle = tk.strong ? THEME.gridStrong : THEME.grid;
        ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, top + h); ctx.stroke();
      }
    }
  }

  draw() {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = THEME.bg;
    ctx.fillRect(0, 0, this.W, this.H);
    if (!this.ds) return;
    const panes = this.getPanes();
    const R = this.renderContext();
    R.graph = this;
    R.bg = (top, h, opts) => this.drawBackground(R, top, h, opts);
    const lay = this.layout(panes);
    this.lastLayout = lay;
    for (const { pane, top, h } of lay) {
      ctx.save();
      ctx.beginPath(); ctx.rect(0, top, this.W, h); ctx.clip();
      try { pane.draw(R, top, h); } catch (e) { console.error('pane draw failed', pane.id, e); }
      ctx.restore();
      if (pane.sepBelow !== false) {
        ctx.fillStyle = THEME.sep;
        ctx.fillRect(0, top + h - 1, this.W, 1);
      }
    }
    // Now line across the data panes
    const first = lay.find((l) => !l.pane.chrome), last = [...lay].reverse().find((l) => !l.pane.chrome);
    const nx = Math.round(R.x(R.now)) + 0.5;
    if (first && nx >= 0 && nx <= this.W) {
      ctx.strokeStyle = THEME.now;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(nx, first.top); ctx.lineTo(nx, last.top + last.h - 1); ctx.stroke();
    }
    this.drawCrosshair(R, lay);
    this.updateStatus();
  }

  snapTime(R, t) {
    if (R.mode === 'hourly') return Math.round(t / HOUR) * HOUR;
    return R.zone.startOfDay(t) + 12 * HOUR;
  }

  // Hover labels, after the original: each graph's main values are labelled beside their
  // data points at once ("yes" labels); secondary series ("please" labels) only show the
  // one nearest the pointer, within 16 px. Labels sit left of the cursor line with a
  // leader to the point, flipping right near the left edge.
  drawCrosshair(R, lay) {
    this.tip.hidden = true;
    if (this.hoverX == null || this.hoverX < 0 || this.hoverX > this.W) return;
    const t = this.snapTime(R, R.tAt(this.hoverX));
    const px = Math.round(R.x(t)) + 0.5;
    const ctx = this.ctx;
    const first = lay.find((l) => !l.pane.chrome), last = [...lay].reverse().find((l) => !l.pane.chrome);
    ctx.save();
    ctx.strokeStyle = THEME.crosshair;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(px, first.top); ctx.lineTo(px, last.top + last.h); ctx.stroke();
    ctx.restore();
    const side = px < this.W * 0.3 ? 1 : -1;
    const hy = this.hoverY;

    for (const { pane, top, h } of lay) {
      if (!pane.readout) continue;
      let rows;
      try { rows = pane.readout(R, t) || []; } catch (e) { console.error(e); rows = []; }
      const toY = (r) => (r.at != null && pane._y ? pane._y(r.at) : NaN);
      const labels = [];
      // Info rows (no position) stack at the top of the pane.
      let infoY = top + Math.min(22, h / 2);
      for (const r of rows.filter((x) => x.info || (x.kind !== 'please' && Number.isNaN(toY(x))))) {
        labels.push({ ...r, y: infoY, py: NaN });
        infoY += 17;
      }
      for (const r of rows.filter((x) => !x.info && x.kind !== 'please')) {
        const y = toY(r);
        if (Number.isNaN(y)) continue;
        labels.push({ ...r, y: Math.max(top + 9, Math.min(top + h - 9, y)), py: y });
      }
      // The single nearest secondary series, if the pointer is in this pane.
      if (hy != null && hy >= top && hy < top + h) {
        let best = null;
        for (const r of rows.filter((x) => x.kind === 'please')) {
          const y = toY(r);
          if (Number.isNaN(y)) continue;
          const d = Math.abs(y - hy);
          if (d <= 16 && (!best || d < best.d)) best = { r, y, d };
        }
        if (best) labels.push({ ...best.r, y: Math.max(top + 9, Math.min(top + h - 9, best.y)), py: best.y, full: true });
      }
      this.placeLabels(labels, top, h);
      for (const l of labels) this.drawLabel(l, px, side);
    }

    // Time label on the axis.
    const axis = lay.find((l) => l.pane.id === 'axis');
    if (axis) {
      const text = R.mode === 'hourly'
        ? `${formatDate(R.zone, t, { year: Math.abs(t - R.now) > 300 * DAY })} ${hourLabel(R.zone.parts(t).h, 0, false)}`
        : formatDate(R.zone, t, { year: true });
      ctx.save();
      ctx.font = FONT_BOLD;
      const w = ctx.measureText(text).width + 12;
      const x0 = Math.max(1, Math.min(this.W - w - 1, px - w / 2));
      ctx.fillStyle = THEME.timePill;
      ctx.beginPath(); ctx.roundRect(x0, axis.top + 1, w, axis.h - 2, 4); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(text, x0 + w / 2, axis.top + axis.h / 2 + 0.5);
      ctx.restore();
    }
  }

  // Spread overlapping labels vertically within a pane.
  placeLabels(labels, top, h) {
    const H = 16;
    labels.sort((a, b) => a.y - b.y);
    for (let i = 1; i < labels.length; i++) {
      if (labels[i].y - labels[i - 1].y < H) labels[i].y = labels[i - 1].y + H;
    }
    const over = labels.length ? labels[labels.length - 1].y - (top + h - 9) : 0;
    if (over > 0) {
      for (const l of labels) l.y -= over;
      for (let i = labels.length - 2; i >= 0; i--) {
        if (labels[i + 1].y - labels[i].y < H) labels[i].y = labels[i + 1].y - H;
      }
    }
  }

  drawLabel(l, px, side) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = FONT_BOLD;
    const vw = ctx.measureText(l.value).width;
    const text = l.label || '';
    ctx.font = FONT_SMALL;
    const lw = text ? ctx.measureText(text).width + 4 : 0;
    const w = vw + lw + 10, h = 15;
    let s = side;
    let x0 = s < 0 ? px - 8 - w : px + 8;
    if (x0 < 1) { s = 1; x0 = px + 8; }
    if (x0 + w > this.W - 1) { s = -1; x0 = px - 8 - w; }
    const y0 = Math.round(l.y - h / 2);
    const color = l.color || THEME.text3;
    // Leader from the box to the data point.
    if (!Number.isNaN(l.py)) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(s < 0 ? x0 + w : x0, l.y);
      ctx.lineTo(px, l.py);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(px, l.py, 2.5, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = THEME.labelBg;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(x0 + 0.5, y0 + 0.5, w, h, 3); ctx.fill(); ctx.stroke();
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = FONT_BOLD;
    ctx.fillStyle = THEME.text;
    ctx.fillText(l.value, x0 + 5, y0 + h / 2 + 1);
    if (text) {
      ctx.font = FONT_SMALL;
      ctx.fillStyle = THEME.text2;
      ctx.fillText(text, x0 + 5 + vw + 4, y0 + h / 2 + 1);
    }
    ctx.restore();
  }

  updateStatus() {
    const what = this.ds ? this.ds.loadingWhat() : [];
    let s = what.length ? `Loading ${what.slice(0, 3).join(', ')}${what.length > 3 ? '…' : ''}` : '';
    const blocks = this.quotaBlocks ? this.quotaBlocks() : [];
    if (blocks.length) {
      const b = blocks[0];
      const when = new Date(b.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const which = b.host.startsWith('archive') ? 'History' : 'Data';
      s = `${which} paused: Open-Meteo ${/daily/i.test(b.reason) ? 'daily' : /hourly/i.test(b.reason) ? 'hourly' : 'rate'} limit reached, resumes ~${when}`;
    }
    if (this.status.textContent !== s) this.status.textContent = s;
    this.status.hidden = !s;
  }
}
