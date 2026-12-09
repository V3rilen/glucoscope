// Time zones, dashboard ranges and time formatting. Pure: callers pass `now`.

// V8 leaves UTC (and Etc/*) out of supportedValuesOf, but existing accounts use it, so it is added first.
export const ZONES = Object.freeze(['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z !== 'UTC')]);
const ZONE_SET = new Set(ZONES);

export const isZone = (value) => typeof value === 'string' && ZONE_SET.has(value);
// A zone stored some other way (for example EST through psql) is displayed as UTC.
export const safeZone = (value) => (isZone(value) ? value : 'UTC');

const HOUR = 3600000;
export const RANGES = new Map([
  ['3h', { ms: 3 * HOUR, label: '3 hours' }],
  ['24h', { ms: 24 * HOUR, label: '24 hours' }],
  ['7d', { ms: 7 * 24 * HOUR, label: '7 days' }],
  ['14d', { ms: 14 * 24 * HOUR, label: '14 days' }],
]);
export const DEFAULT_RANGE = '24h';
export const isRange = (value) => typeof value === 'string' && RANGES.has(value);
export const readRange = (value) => (isRange(value) ? value : DEFAULT_RANGE);

const formatters = new Map();
export function formatter(zone, options) {
  const key = `${zone}|${JSON.stringify(options)}`;
  if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat('en-US', { timeZone: zone, ...options }));
  return formatters.get(key);
}

export const formatClock = (date, zone) => formatter(zone, { hour: 'numeric', minute: '2-digit' }).format(date);
export const formatDayClock = (date, zone) =>
  formatter(zone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);
const dayKey = (date, zone) => formatter(zone, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

const plural = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;

// "5 minutes ago (2:05 PM)", or with the date when the reading is not from today in the zone.
export function describeAge(date, now, zone) {
  const minutes = Math.floor((now - date) / 60000);
  let ago;
  if (minutes < 1) ago = 'Just now';
  else if (minutes < 60) ago = plural(minutes, 'minute');
  else if (minutes < 24 * 60) ago = plural(Math.floor(minutes / 60), 'hour');
  else ago = plural(Math.floor(minutes / (24 * 60)), 'day');
  const when = dayKey(date, zone) === dayKey(now, zone) ? formatClock(date, zone) : formatDayClock(date, zone);
  return `${ago} (${when})`;
}

// Wall-clock parts of an instant in a zone, as numbers. h23 so midnight is 0, never 24.
function wallParts(ms, zone) {
  const f = formatter(zone, {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
}

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

// A datetime-local value ("2026-01-15T08:30") read as wall-clock time in `zone` → Date, or null when
// it is malformed, not a real calendar time, or never existed on that zone's clock (a spring-forward gap).
// An ambiguous fall-back time gives the earlier instant.
export function zonedToUtc(local, zone) {
  const m = typeof local === 'string' ? LOCAL_TIME.exec(local) : null;
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0));
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(wall);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) {
    return null;
  }
  // Offset guesses from a day either side, so both offsets around a DST change are tried; the earlier match wins.
  const candidates = [];
  for (const probe of [wall - 24 * HOUR, wall + 24 * HOUR]) {
    const t = wall - (wallParts(probe, zone) - probe);
    if (wallParts(t, zone) === wall && !candidates.includes(t)) candidates.push(t);
  }
  return candidates.length ? new Date(Math.min(...candidates)) : null;
}

// The value for <input type="datetime-local">, to the minute, in the zone.
export function toLocalInput(date, zone) {
  const w = new Date(wallParts(date, zone));
  return w.toISOString().slice(0, 16);
}

// T-022 day comments. A day is a calendar date in the patient's zone, written 'YYYY-MM-DD'.
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// The date of an instant in a zone, as 'YYYY-MM-DD'.
export const localDate = (date, zone) => toLocalInput(date, zone).slice(0, 10);

// True for a string 'YYYY-MM-DD' that is a real calendar day (no 2026-02-30).
export function isRealDate(value) {
  const m = typeof value === 'string' ? DATE.exec(value) : null;
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value;
}

// 'YYYY-MM-DD' moved by n days (calendar arithmetic, no zone involved).
export function addDays(value, n) {
  const [y, mo, d] = value.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d + n)).toISOString().slice(0, 10);
}
