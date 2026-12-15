// Time-zone helpers for a location's IANA zone, independent of the browser's own zone.
// All instants are epoch milliseconds (UTC). "Wall" times are local clock readings
// encoded as if they were UTC, which makes calendar arithmetic easy.

export const HOUR = 3600e3;
export const DAY = 86400e3;

// Cumulative day counts for a leap year, used to give every calendar day a stable
// index 0..365 (Feb 29 = 59, Mar 1 = 60 in every year) for climatology lookups.
const LEAP_CUM = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335];
export const leapDoy = (m, d) => LEAP_CUM[m] + d - 1;

export class Zone {
  constructor(name) {
    this.name = name || 'UTC';
    try {
      this.fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: this.name, hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', second: 'numeric',
      });
    } catch {
      this.name = 'UTC';
      this.fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC', hourCycle: 'h23',
        year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', second: 'numeric',
      });
    }
    this.cache = new Map();
  }

  // Milliseconds to add to a UTC instant to get local wall time.
  offset(t) {
    const key = Math.floor(t / HOUR);
    let off = this.cache.get(key);
    if (off !== undefined) return off;
    const p = {};
    for (const { type, value } of this.fmt.formatToParts(new Date(key * HOUR))) p[type] = value;
    const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    off = wall - key * HOUR;
    if (this.cache.size > 200000) this.cache.clear();
    this.cache.set(key, off);
    return off;
  }

  wall(t) { return t + this.offset(t); }

  parts(t) {
    const d = new Date(this.wall(t));
    return {
      y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(),
      h: d.getUTCHours(), mi: d.getUTCMinutes(), dow: d.getUTCDay(),
    };
  }

  // UTC instant for a local wall-clock time. Month/day overflow is normalised.
  fromLocal(y, m, d, h = 0, mi = 0) {
    const guess = Date.UTC(y, m, d, h, mi);
    let t = guess - this.offset(guess);
    t = guess - this.offset(t);
    return t;
  }

  startOfDay(t) {
    const p = this.parts(t);
    return this.fromLocal(p.y, p.m, p.d);
  }

  addDays(dayStart, n) {
    const p = this.parts(dayStart + 12 * HOUR);
    return this.fromLocal(p.y, p.m, p.d + n);
  }

  // Fractional day index in the leap-year calendar (0..366), for smooth climatology.
  leapDoyFrac(t) {
    const w = this.wall(t);
    const d = new Date(w);
    const m = d.getUTCMonth(), day = d.getUTCDate();
    const frac = (w - Date.UTC(d.getUTCFullYear(), m, day)) / DAY;
    return leapDoy(m, day) + frac;
  }
}

// Locale preferences for labels.
const resolved = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions();
export const uses12h = resolved.hourCycle === 'h12' || resolved.hourCycle === 'h11';

export const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MON_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

export function hourLabel(h, mi = 0, compact = true) {
  if (uses12h) {
    const hh = h % 12 === 0 ? 12 : h % 12;
    const ap = h < 12 ? 'a' : 'p';
    if (mi) return `${hh}:${String(mi).padStart(2, '0')}${ap}`;
    return compact ? `${hh}${ap}` : `${hh}${ap}m`;
  }
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}

export function formatTime(zone, t) {
  const p = zone.parts(t);
  return hourLabel(p.h, p.mi, false);
}

export function formatDate(zone, t, { year = false, dow = true } = {}) {
  const p = zone.parts(t);
  let s = `${dow ? DOW_SHORT[p.dow] + ' ' : ''}${p.d} ${MON_SHORT[p.m]}`;
  if (year) s += ` ${p.y}`;
  return s;
}
