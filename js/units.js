// Unit conversion. Data is stored in Open-Meteo's metric units:
// temperature °C, precipitation mm, snowfall cm, wind km/h, pressure hPa,
// visibility m, snow depth m.

export const UNIT_OPTIONS = {
  temperature: [['c', '°C'], ['f', '°F']],
  precip: [['mm', 'mm'], ['in', 'in']],
  wind: [['kmh', 'km/h'], ['mph', 'mph'], ['ms', 'm/s'], ['kn', 'kn']],
  pressure: [['hpa', 'hPa'], ['inhg', 'inHg'], ['mmhg', 'mmHg']],
  distance: [['km', 'km'], ['mi', 'mi']],
};

export const UNIT_NAMES = {
  temperature: 'Temperature', precip: 'Precipitation', wind: 'Wind speed',
  pressure: 'Pressure', distance: 'Distance',
};

export function defaultUnits() {
  const lang = (navigator.language || 'en-GB').toLowerCase();
  const region = lang.split('-')[1] || '';
  if (['us', 'lr', 'mm'].includes(region)) {
    return { temperature: 'f', precip: 'in', wind: 'mph', pressure: 'inhg', distance: 'mi' };
  }
  if (region === 'gb') {
    return { temperature: 'c', precip: 'mm', wind: 'mph', pressure: 'hpa', distance: 'mi' };
  }
  return { temperature: 'c', precip: 'mm', wind: 'kmh', pressure: 'hpa', distance: 'km' };
}

// kind -> { conv(v), label, decimals }
export function makeConverters(u) {
  const T = u.temperature === 'f'
    ? { conv: (c) => c * 9 / 5 + 32, label: '°F', dec: 0, unconv: (f) => (f - 32) * 5 / 9 }
    : { conv: (c) => c, label: '°C', dec: 0, unconv: (c) => c };
  const tempDiff = u.temperature === 'f' ? 9 / 5 : 1;
  const P = u.precip === 'in'
    ? { conv: (mm) => mm / 25.4, label: 'in', dec: 2 }
    : { conv: (mm) => mm, label: 'mm', dec: 1 };
  const S = u.precip === 'in'
    ? { conv: (cm) => cm / 2.54, label: 'in', dec: 1 }
    : { conv: (cm) => cm, label: 'cm', dec: 1 };
  const SD = u.precip === 'in'
    ? { conv: (m) => m * 39.37, label: 'in', dec: 0 }
    : { conv: (m) => m * 100, label: 'cm', dec: 0 };
  const W = {
    kmh: { conv: (v) => v, label: 'km/h', dec: 0 },
    mph: { conv: (v) => v / 1.609344, label: 'mph', dec: 0 },
    ms: { conv: (v) => v / 3.6, label: 'm/s', dec: 1 },
    kn: { conv: (v) => v / 1.852, label: 'kn', dec: 0 },
  }[u.wind];
  const PR = {
    hpa: { conv: (v) => v, label: 'hPa', dec: 0 },
    inhg: { conv: (v) => v * 0.0295300, label: 'inHg', dec: 2 },
    mmhg: { conv: (v) => v * 0.750062, label: 'mmHg', dec: 0 },
  }[u.pressure];
  const D = u.distance === 'mi'
    ? { conv: (m) => m / 1609.344, label: 'mi', dec: 1 }
    : { conv: (m) => m / 1000, label: 'km', dec: 1 };
  const PCT = { conv: (v) => v, label: '%', dec: 0 };
  const NONE = { conv: (v) => v, label: '', dec: 1 };
  return { temperature: T, tempDiff, precip: P, snow: S, snowDepth: SD, wind: W, pressure: PR,
    distance: D, percent: PCT, none: NONE };
}

export function fmt(conv, v, withUnit = true) {
  if (v == null || Number.isNaN(v)) return '–';
  const x = conv.conv(v);
  let s = x.toFixed(conv.dec);
  if (s === '-0') s = '0';
  if (!withUnit) return s;
  if (conv.label.startsWith('°') || conv.label === '%') return s + conv.label;
  return conv.label ? `${s} ${conv.label}` : s;
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (deg) => (deg == null || Number.isNaN(deg)) ? '' : COMPASS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
