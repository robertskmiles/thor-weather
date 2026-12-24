// Weather icons, drawn as vector shapes (no bitmaps) and layered the way WeatherSpark's
// ConditionsIcon did: sun or moon, then a cloud layer sized by cloud cover (darker when
// precipitating), then a precipitation layer. Each distinct icon is rendered once per
// pixel size into a small offscreen canvas and reused.

export const WMO = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Freezing fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
  56: 'Light freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain',
  66: 'Light freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Light showers', 81: 'Showers', 82: 'Heavy showers',
  85: 'Snow showers', 86: 'Heavy snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with heavy hail',
};

export const describe = (code) => WMO[code] ?? '';

export const ICON_W = 42;
export const ICON_H = 45;
export const SKY_BLUE = '#95b6df';
export const SKY_GRAY = '#999999';

// Kept for callers that redraw once icons have loaded; vector icons are ready at once.
export const onIconsReady = (fn) => fn();

// The original's icon codes.
const DRIZZLE = 1, RAIN_SLIGHT = 2, RAIN_MODERATE = 3, RAIN_HEAVY = 4, FREEZING_RAIN = 5,
  SLEET = 6, SNOW_SLIGHT = 7, SNOW_MODERATE = 8, SNOW_HEAVY = 9, THUNDER = 10;

export function iconCodeFromWmo(w) {
  if (w == null || Number.isNaN(w)) return NaN;
  if (w === 51 || w === 53 || w === 55) return DRIZZLE;
  if (w === 56 || w === 57 || w === 66 || w === 67) return FREEZING_RAIN;
  if (w === 61 || w === 80) return RAIN_SLIGHT;
  if (w === 63 || w === 81) return RAIN_MODERATE;
  if (w === 65 || w === 82) return RAIN_HEAVY;
  if (w === 71 || w === 77 || w === 85) return SNOW_SLIGHT;
  if (w === 73) return SNOW_MODERATE;
  if (w === 75 || w === 86) return SNOW_HEAVY;
  if (w >= 95) return THUNDER;
  return 0;
}

// Cloud fraction implied by a WMO code, for when no cloud cover value is available.
const cloudFromWmo = (w) => (w === 0 ? 0.1 : w === 1 ? 0.3 : w === 2 ? 0.5 : 0.9);

// ---- Drawing, in the 42×45 icon box ----

const SUN = '#f7b51e', SUN_RAY = '#f29d12';
const MOON = '#f4efd2', MOON_EDGE = '#a9a487';
const ICE = '#5fb4d9';
let RAIN = '#2b78c9', SNOW = '#4d86c4';
const CLOUD = {
  dry: { fill: '#ffffff', back: '#e4e9ee', edge: '#8e9ba8' },
  wet: { fill: '#aab4be', back: '#c9d0d7', edge: '#66737f' },
};
const CLOUD_DARK = {
  dry: { fill: '#b4bdc6', back: '#8b96a1', edge: '#5d6873' },
  wet: { fill: '#7b8792', back: '#616c77', edge: '#46515c' },
};
let onDark = false;

// Icons drawn straight onto a dark graph: lighter rain and snow, less glaring cloud.
export function setIconsDark(dark) {
  RAIN = dark ? '#5a9df0' : '#2b78c9';
  SNOW = dark ? '#a9cdf5' : '#4d86c4';
  onDark = dark;
  cache.clear();
}

function sun(c) {
  c.save();
  c.translate(15, 15);
  c.strokeStyle = SUN_RAY; c.lineWidth = 2.2; c.lineCap = 'round';
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    c.beginPath(); c.moveTo(Math.cos(a) * 9.5, Math.sin(a) * 9.5); c.lineTo(Math.cos(a) * 12.5, Math.sin(a) * 12.5); c.stroke();
  }
  c.fillStyle = SUN; c.beginPath(); c.arc(0, 0, 7, 0, Math.PI * 2); c.fill();
  c.restore();
}

// Drawn on its own layer so the cut-out bite only removes moon.
function moon(c, size) {
  const m = document.createElement('canvas');
  m.width = c.canvas.width; m.height = c.canvas.height;
  const x = m.getContext('2d');
  x.setTransform(c.getTransform());
  x.fillStyle = MOON; x.strokeStyle = MOON_EDGE; x.lineWidth = 1.2;
  x.beginPath(); x.arc(15, 15, 9, 0, Math.PI * 2); x.fill(); x.stroke();
  x.globalCompositeOperation = 'destination-out';
  x.beginPath(); x.arc(20.5, 11, 8, 0, Math.PI * 2); x.fill();
  x.globalCompositeOperation = 'source-over';
  // Outline the inner edge of the crescent: the bite's rim, where it lies inside the moon.
  x.beginPath(); x.arc(15, 15, 9, 0, Math.PI * 2); x.clip();
  x.beginPath(); x.arc(20.5, 11, 8, 0, Math.PI * 2); x.stroke();
  c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(m, 0, 0); c.restore();
}

// A puffy cloud of width w whose flat base sits at y = base, centred on cx.
function cloudPath(c, cx, base, w) {
  const r1 = 0.2 * w, r2 = 0.27 * w, r3 = 0.21 * w, hb = 0.16 * w;
  c.beginPath();
  c.arc(cx - 0.26 * w, base - r1, r1, 0, Math.PI * 2);
  c.moveTo(cx + 0.03 * w + r2, base - 0.36 * w);
  c.arc(cx + 0.03 * w, base - 0.36 * w, r2, 0, Math.PI * 2);
  c.moveTo(cx + 0.27 * w + r3, base - r3);
  c.arc(cx + 0.27 * w, base - r3, r3, 0, Math.PI * 2);
  c.roundRect(cx - 0.46 * w, base - hb * 1.4, 0.92 * w, hb * 1.4, hb * 0.7);
}

function cloud(c, cx, base, w, fill, edge) {
  cloudPath(c, cx, base, w);
  c.lineWidth = 2.4; c.strokeStyle = edge; c.lineJoin = 'round'; c.stroke();
  c.fillStyle = fill; c.fill();
}

// Cloud layer by cover level 1–4 (few, scattered, broken, overcast); level -1 = unknown.
function clouds(c, level, wet, background) {
  const k = (onDark && !background ? CLOUD_DARK : CLOUD)[wet ? 'wet' : 'dry'];
  const base = wet ? 29 : 32;
  if (level === -1) {
    c.setLineDash([2.5, 2]);
    cloud(c, 24, base, 26, 'rgba(255,255,255,0.6)', k.edge);
    c.setLineDash([]);
    return;
  }
  if (level === 1) cloud(c, 28, base, 19, k.fill, k.edge);
  else if (level === 2) cloud(c, 26, base, 26, k.fill, k.edge);
  else if (level === 3) {
    cloud(c, 15, base - 8, 18, k.back, k.edge);
    cloud(c, 25, base, 29, k.fill, k.edge);
  } else if (level === 4) {
    cloud(c, 15, base - 8, 26, k.back, k.edge);
    cloud(c, 24, base, 33, k.fill, k.edge);
  }
}

function streak(c, x, y, len, color = RAIN) {
  c.strokeStyle = color; c.lineWidth = 2; c.lineCap = 'round';
  c.beginPath(); c.moveTo(x, y); c.lineTo(x - len * 0.35, y + len); c.stroke();
}

function flake(c, x, y, r, color) {
  c.strokeStyle = color; c.lineWidth = 1.4; c.lineCap = 'round';
  c.beginPath();
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI) / 3 + Math.PI / 2;
    c.moveTo(x - Math.cos(a) * r, y - Math.sin(a) * r); c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
  }
  c.stroke();
}

function dot(c, x, y, r, color) {
  c.fillStyle = color; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
}

function bolt(c) {
  c.beginPath();
  c.moveTo(24, 29); c.lineTo(18.5, 37); c.lineTo(22, 37); c.lineTo(19, 44.5); c.lineTo(27, 34.5); c.lineTo(23.2, 34.5); c.lineTo(26.5, 29);
  c.closePath();
  c.fillStyle = '#ffd21f'; c.strokeStyle = '#b07d00'; c.lineWidth = 1; c.lineJoin = 'round';
  c.fill(); c.stroke();
}

// Precipitation below the cloud, y ≈ 31–44. Snow is white on the sky tile, blue on white.
function precip(c, code, background) {
  const snow = background ? '#ffffff' : SNOW;
  switch (code) {
    case DRIZZLE:
      for (const [x, y] of [[15, 34], [23, 33], [31, 34], [19, 40], [27, 40]]) dot(c, x, y, 1.3, RAIN);
      break;
    case RAIN_SLIGHT:
      streak(c, 19, 33, 6); streak(c, 29, 33, 6);
      break;
    case RAIN_MODERATE:
      streak(c, 15, 33, 7); streak(c, 23, 34, 7); streak(c, 31, 33, 7);
      break;
    case RAIN_HEAVY:
      for (const x of [13, 19.5, 26, 32.5]) streak(c, x, 32, 7);
      streak(c, 17, 40, 4.5); streak(c, 30, 40, 4.5);
      break;
    case FREEZING_RAIN:
      streak(c, 16, 33, 6); streak(c, 30, 33, 6);
      flake(c, 23, 37, 3, ICE);
      break;
    case SLEET:
      streak(c, 15, 33, 6); flake(c, 23, 36, 2.6, snow); streak(c, 32, 33, 6); dot(c, 19, 42, 1.5, snow); dot(c, 28, 42, 1.5, snow);
      break;
    case SNOW_SLIGHT:
      flake(c, 18, 36, 3, snow); flake(c, 28, 37, 3, snow);
      break;
    case SNOW_MODERATE:
      flake(c, 14, 35, 3, snow); flake(c, 23, 38, 3, snow); flake(c, 32, 35, 3, snow);
      break;
    case SNOW_HEAVY:
      for (const [x, y] of [[12, 34], [21, 34], [30, 34], [16.5, 41], [25.5, 41], [34, 41]]) flake(c, x, y, 2.7, snow);
      break;
    case THUNDER:
      streak(c, 14, 33, 6); streak(c, 32, 33, 6); bolt(c);
      break;
  }
}

function fog(c, background) {
  c.strokeStyle = background ? 'rgba(255,255,255,0.9)' : 'rgba(110,120,130,0.85)';
  c.lineWidth = 2; c.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    const y = 33 + i * 4.5, inset = (i % 2) * 3.5;
    c.beginPath(); c.moveTo(9 + inset, y); c.lineTo(33 - inset, y); c.stroke();
  }
}

// Forecast thresholds from ConditionsIcon: clear / few / scattered / broken / overcast.
const T = [0.2, 0.4, 0.6, 0.8];
const cloudLevel = (f) => (Number.isNaN(f) ? -1 : f <= T[0] ? 0 : f <= T[1] ? 1 : f <= T[2] ? 2 : f <= T[3] ? 3 : 4);

const cache = new Map();

function render(pw, ph, isDay, level, code, background, isFog) {
  const cv = document.createElement('canvas');
  cv.width = pw; cv.height = ph;
  const c = cv.getContext('2d');
  c.scale(pw / ICON_W, ph / ICON_H);
  if (background) {
    c.fillStyle = isDay ? SKY_BLUE : SKY_GRAY;
    c.beginPath(); c.roundRect(0, 0, ICON_W, ICON_H, 5); c.fill();
  }
  if (level < 4) (isDay ? sun(c) : moon(c));
  if (level !== 0) clouds(c, level, code > 0, background);
  if (code > 0) precip(c, code, background);
  if (isFog) fog(c, background);
  return cv;
}

// Draw centred at (x, y), scaled so the 42×45 box is `size` px tall.
// `cloudCover` is 0–100; `background` paints the rounded sky tile behind it.
export function drawIcon(ctx, wmo, isDay, x, y, size, cloudCover, { background = false, sleet = false } = {}) {
  let code = iconCodeFromWmo(wmo);
  if (sleet && code >= RAIN_SLIGHT && code <= RAIN_HEAVY) code = SLEET;
  let f = cloudCover == null || Number.isNaN(cloudCover) ? NaN : cloudCover / 100;
  if (Number.isNaN(f) && !Number.isNaN(wmo) && wmo != null) f = cloudFromWmo(wmo);
  if (Number.isNaN(f) && Number.isNaN(code)) return;
  const s = size / ICON_H;
  const w = ICON_W * s, h = ICON_H * s;
  // Render at device resolution so icons stay sharp at any zoom or pixel density.
  const tr = ctx.getTransform();
  const k = Math.hypot(tr.a, tr.b) || 1;
  const pw = Math.max(1, Math.round(w * k)), ph = Math.max(1, Math.round(h * k));
  // Precipitation always falls from at least a scattered layer.
  const level = code > 0 ? Math.max(2, cloudLevel(f)) : cloudLevel(f);
  const isFog = wmo === 45 || wmo === 48;
  const key = `${pw}|${ph}|${isDay ? 1 : 0}|${level}|${Number.isNaN(code) ? -1 : code}|${background ? 1 : 0}|${isFog ? 1 : 0}`;
  let im = cache.get(key);
  if (!im) {
    if (cache.size > 500) cache.clear();
    im = render(pw, ph, isDay, level, Number.isNaN(code) ? 0 : code, background, isFog);
    cache.set(key, im);
  }
  ctx.drawImage(im, x - w / 2, y - h / 2, w, h);
}

// The original's sky wording.
export function cloudText(cloudCover, isDay) {
  const f = cloudCover / 100;
  if (Number.isNaN(f)) return 'Unknown sky';
  if (f <= T[0]) return isDay ? 'Sunny' : 'Clear';
  if (f <= T[1]) return isDay ? 'Mostly sunny' : 'Mostly clear';
  if (f <= T[2]) return 'Partly cloudy';
  if (f <= T[3]) return 'Mostly cloudy';
  return 'Overcast';
}
