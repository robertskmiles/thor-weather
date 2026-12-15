// Weather icons, composited from the original WeatherSpark bitmaps (42×45 px each, in
// img/ws/) the same way its ConditionsIcon did: sun or moon, then a cloud layer (dark
// variant when precipitating), then a precipitation layer.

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

const NAMES = [
  'sun', 'moon', 'clouds_unknown', 'clouds_few', 'clouds_few_dark', 'clouds_scattered',
  'clouds_scattered_dark', 'clouds_broken', 'clouds_broken_dark', 'clouds_overcast',
  'clouds_overcast_dark', 'precip_unknown', 'precip_drizzle', 'precip_rain_slight',
  'precip_rain_moderate', 'precip_rain_heavy', 'precip_freezing_rain', 'precip_sleet',
  'precip_snow_slight', 'precip_snow_moderate', 'precip_snow_heavy', 'precip_thunder',
];
// White snow and sleet would vanish on a white graph, so (like the original's *_BG
// assets) a darkened copy is used when there is no sky background.
const TINTED = ['precip_sleet', 'precip_snow_slight', 'precip_snow_moderate', 'precip_snow_heavy'];

const img = {};
let pending = NAMES.length;
const readyListeners = new Set();
export const onIconsReady = (fn) => { if (pending === 0) fn(); else readyListeners.add(fn); };

function tint(image) {
  const c = document.createElement('canvas');
  c.width = image.width; c.height = image.height;
  const x = c.getContext('2d');
  x.drawImage(image, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height);
  // ColorTransform offsets from the original: r-207, g-102, b-76.
  for (let i = 0; i < d.data.length; i += 4) {
    d.data[i] = Math.max(0, d.data[i] - 207);
    d.data[i + 1] = Math.max(0, d.data[i + 1] - 102);
    d.data[i + 2] = Math.max(0, d.data[i + 2] - 76);
  }
  x.putImageData(d, 0, 0);
  return c;
}

for (const n of NAMES) {
  const im = new Image();
  im.onload = im.onerror = () => {
    if (im.naturalWidth) {
      img[n] = im;
      if (TINTED.includes(n)) img[n + '_bg'] = tint(im);
    }
    if (--pending === 0) for (const fn of readyListeners) fn();
  };
  im.src = new URL(`../img/ws/${n}.png`, import.meta.url).href;
}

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

// Forecast thresholds from ConditionsIcon: clear / few / scattered / broken / overcast.
const T = [0.2, 0.4, 0.6, 0.8];

function cloudImage(f, wet) {
  if (Number.isNaN(f)) return img.clouds_unknown;
  if (f <= T[0]) return null;
  const k = f <= T[1] ? 'few' : f <= T[2] ? 'scattered' : f <= T[3] ? 'broken' : 'overcast';
  return img[`clouds_${k}${wet ? '_dark' : ''}`];
}

function precipImage(code, background) {
  const bg = background ? '' : '_bg';
  switch (code) {
    case DRIZZLE: return img.precip_drizzle;
    case RAIN_SLIGHT: return img.precip_rain_slight;
    case RAIN_MODERATE: return img.precip_rain_moderate;
    case RAIN_HEAVY: return img.precip_rain_heavy;
    case FREEZING_RAIN: return img.precip_freezing_rain;
    case SLEET: return img['precip_sleet' + bg];
    case SNOW_SLIGHT: return img['precip_snow_slight' + bg];
    case SNOW_MODERATE: return img['precip_snow_moderate' + bg];
    case SNOW_HEAVY: return img['precip_snow_heavy' + bg];
    case THUNDER: return img.precip_thunder;
    default: return null;
  }
}

// Draw centred at (x, y), scaled so the 42×45 tile is `size` px tall.
// `cloudCover` is 0–100; `background` paints the original's rounded sky tile.
export function drawIcon(ctx, wmo, isDay, x, y, size, cloudCover, { background = false, sleet = false } = {}) {
  let code = iconCodeFromWmo(wmo);
  if (sleet && code >= RAIN_SLIGHT && code <= RAIN_HEAVY) code = SLEET;
  let f = cloudCover == null || Number.isNaN(cloudCover) ? NaN : cloudCover / 100;
  if (Number.isNaN(f) && !Number.isNaN(wmo) && wmo != null) f = cloudFromWmo(wmo);
  if (Number.isNaN(f) && Number.isNaN(code)) return;
  const s = size / ICON_H;
  const w = ICON_W * s, h = ICON_H * s;
  const x0 = x - w / 2, y0 = y - h / 2;
  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  if (background) {
    ctx.fillStyle = isDay ? SKY_BLUE : SKY_GRAY;
    ctx.beginPath();
    ctx.roundRect(x0, y0, w, h, 5 * s);
    ctx.fill();
  }
  const layers = [];
  if (!(f >= T[3])) layers.push(isDay ? img.sun : img.moon);
  layers.push(cloudImage(f, code > 0));
  layers.push(Number.isNaN(code) ? null : precipImage(code, background));
  for (const im of layers) if (im) ctx.drawImage(im, x0, y0, w, h);
  if (wmo === 45 || wmo === 48) {
    // No fog bitmap in the original; add a few haze lines.
    ctx.strokeStyle = background ? 'rgba(255,255,255,0.85)' : 'rgba(110,120,130,0.8)';
    ctx.lineWidth = Math.max(1, 2 * s);
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const yy = y0 + h * (0.68 + i * 0.1);
      ctx.beginPath(); ctx.moveTo(x0 + w * (0.22 + (i % 2) * 0.08), yy); ctx.lineTo(x0 + w * (0.78 - (i % 2) * 0.08), yy); ctx.stroke();
    }
  }
  ctx.restore();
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
