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
