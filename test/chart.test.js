// T-019: the pure chart builder and time helpers. Fixed instants only, never Date.now().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildChart, Y_MIN, Y_MAX } from '../src/lib/chart.js';
import { ZONES, isZone, safeZone, readRange, isRange, describeAge, zonedToUtc, toLocalInput } from '../src/lib/time.js';

const MIN = 60000;
const FROM = Date.UTC(2026, 0, 15, 12, 0); // 15 Jan 2026, no DST anywhere relevant
const TO = FROM + 3 * 60 * MIN;
const base = { from: FROM, to: TO, low: 70, high: 180, timeZone: 'UTC', range: '3h' };
const hourLabel = (t, zone) => new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric' }).format(t);
const points = (d) => d.split(/(?=[ML])/).map((s) => s.trim());

test('y is scaled to 40–400 and values outside are drawn at the edge', () => {
  const c = buildChart({ ...base, readings: [{ time: FROM, mgdl: Y_MIN }, { time: FROM + 5 * MIN, mgdl: Y_MAX }, { time: FROM + 10 * MIN, mgdl: 20 }, { time: FROM + 15 * MIN, mgdl: 600 }] });
  const ys = points(c.d).map((p) => Number(p.split(' ')[1]));
  assert.deepEqual(ys, [c.bottom, c.plot.top, c.bottom, c.plot.top]);
  assert.deepEqual(c.yTicks.map((t) => t.label), ['40', '70', '180', '400']);
  assert.deepEqual(c.bands.map((b) => b.kind), ['high', 'in', 'low']);
});

test('a gap of more than 15 minutes breaks the line', () => {
  const c = buildChart({ ...base, readings: [{ time: FROM, mgdl: 100 }, { time: FROM + 5 * MIN, mgdl: 110 }, { time: FROM + 25 * MIN, mgdl: 120 }] });
  assert.deepEqual(points(c.d).map((p) => p[0]), ['M', 'L', 'M']);
});

test('no readings give no path; non-finite values are dropped', () => {
  assert.equal(buildChart({ ...base, readings: [] }).d, '');
  const c = buildChart({ ...base, readings: [{ time: NaN, mgdl: 100 }, { time: FROM, mgdl: Number.NaN }, { time: new Date(FROM), mgdl: 100 }] });
  assert.equal(points(c.d).length, 1);
  assert.doesNotMatch(c.d, /NaN|Infinity/);
});

test('x ticks fall on local hours in the given zone, including a half-hour offset', () => {
  const denver = buildChart({ ...base, timeZone: 'America/Denver', readings: [] });
  assert.deepEqual(denver.xTicks.map((t) => t.label), [0, 1, 2, 3].map((h) => hourLabel(FROM + h * 60 * MIN, 'America/Denver')));
  assert.equal(denver.xTicks[0].x, denver.plot.left);
  const kolkata = buildChart({ ...base, timeZone: 'Asia/Kolkata', readings: [] });
  assert.deepEqual(kolkata.xTicks.map((t) => t.label), [0, 1, 2].map((h) => hourLabel(FROM + 30 * MIN + h * 60 * MIN, 'Asia/Kolkata')));
});

test('the zone list starts with UTC; zone and range checks accept strings from the allowlist only', () => {
  assert.equal(ZONES[0], 'UTC');
  assert.ok(isZone('UTC') && isZone('America/Denver'));
  for (const bad of [['UTC'], 'Mars/Olympus', 'toString', undefined]) assert.equal(isZone(bad), false);
  assert.equal(safeZone('EST'), 'UTC');
  assert.equal(readRange('7d'), '7d');
  for (const bad of [['7d'], 'toString', 'constructor', '', undefined]) {
    assert.equal(isRange(bad), false);
    assert.equal(readRange(bad), '24h');
  }
});

test('describeAge wording, with the date only when the reading is not from today', () => {
  const now = Date.UTC(2026, 0, 15, 20, 0);
  const clock = (t) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' }).format(t);
  assert.equal(describeAge(now - 30000, now, 'UTC'), `Just now (${clock(now - 30000)})`);
  assert.equal(describeAge(now + 10 * MIN, now, 'UTC'), `Just now (${clock(now + 10 * MIN)})`);
  assert.equal(describeAge(now - MIN, now, 'UTC'), `1 minute ago (${clock(now - MIN)})`);
  assert.equal(describeAge(now - 7 * MIN, now, 'UTC'), `7 minutes ago (${clock(now - 7 * MIN)})`);
  assert.equal(describeAge(now - 2 * 60 * MIN, now, 'UTC'), `2 hours ago (${clock(now - 2 * 60 * MIN)})`);
  const old = now - 3 * 24 * 60 * MIN;
  const dated = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(old);
  assert.equal(describeAge(old, now, 'UTC'), `3 days ago (${dated})`);
});

// T-020
test('fingersticks are dots, clamped like the line; non-finite ones are dropped; none by default', () => {
  const c = buildChart({ ...base, readings: [{ time: FROM, mgdl: 100 }], fingersticks: [{ time: FROM + 60 * MIN, mgdl: 600 }, { time: NaN, mgdl: 100 }, { time: FROM, mgdl: Number.NaN }] });
  assert.equal(c.dots.length, 1);
  assert.equal(c.dots[0].y, c.plot.top);
  assert.equal(c.dots[0].x, c.plot.left + c.plot.width / 3);
  assert.deepEqual(buildChart({ ...base, readings: [] }).dots, []);
  assert.equal(c.dots[0].label, '', 'no label by default');
  assert.equal(buildChart({ ...base, readings: [], fingersticks: [{ time: FROM, mgdl: 90, label: 'x' }] }).dots[0].label, 'x');
});

test('zonedToUtc reads a datetime-local value in the zone, across DST, and refuses impossible times', () => {
  const z = 'America/Denver';
  const iso = (v) => zonedToUtc(v, z)?.toISOString() ?? null;
  assert.equal(iso('2026-01-15T08:30'), '2026-01-15T15:30:00.000Z');
  assert.equal(iso('2026-11-01T01:30'), '2026-11-01T07:30:00.000Z', 'fall-back hour: the earlier instant');
  assert.equal(iso('2026-03-08T02:30'), null, 'spring-forward gap never existed');
  assert.equal(iso('2026-03-08T03:00'), '2026-03-08T09:00:00.000Z');
  for (const bad of ['2026-02-30T08:00', '2026-01-15T24:00', '2026-01-15 08:30', '', undefined]) assert.equal(iso(bad), null, String(bad));
  assert.equal(toLocalInput(new Date('2026-01-15T15:30:45Z'), z), '2026-01-15T08:30');
});
