// Builds the dashboard chart as numbers and label strings only. The template writes the
// SVG elements with normal escaping, so no `| raw` is needed (I2).
import { formatter } from './time.js';

export const Y_MIN = 40;
export const Y_MAX = 400;
export const GAP_MS = 15 * 60000;
const QUARTER_HOUR = 15 * 60000;
const PAD = { left: 44, right: 12, top: 10, bottom: 26 };

const round = (n) => Math.round(n * 10) / 10;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Local tick instants: every `step` hours (hourly ranges) or every `step` days at local midnight.
// Walks quarter hours so half-hour offsets and DST days still land on local boundaries.
function ticks(from, to, zone, unit, step) {
  const parts = formatter(zone, { hour: 'numeric', minute: 'numeric', day: 'numeric', hourCycle: 'h23' });
  const out = [];
  let midnights = 0;
  for (let t = Math.ceil(from / QUARTER_HOUR) * QUARTER_HOUR; t <= to; t += QUARTER_HOUR) {
    const p = Object.fromEntries(parts.formatToParts(t).map((x) => [x.type, x.value]));
    if (Number(p.minute) !== 0) continue;
    const hour = Number(p.hour);
    if (unit === 'hour' && hour % step === 0) out.push(t);
    if (unit === 'day' && hour === 0 && midnights++ % step === 0) out.push(t);
  }
  return out;
}

const TICKS = {
  '3h': { unit: 'hour', step: 1 },
  '24h': { unit: 'hour', step: 3 },
  '7d': { unit: 'day', step: 1 },
  '14d': { unit: 'day', step: 2 },
};

// readings: [{ time: Date | ms, mgdl }], sorted by time. from, to: ms. low, high: the target range.
export function buildChart({ readings, from, to, low, high, timeZone, range, width = 800, height = 300 }) {
  const plot = { left: PAD.left, top: PAD.top, width: width - PAD.left - PAD.right, height: height - PAD.top - PAD.bottom };
  const x = (t) => round(plot.left + ((clamp(t, from, to) - from) / (to - from)) * plot.width);
  const y = (v) => round(plot.top + ((Y_MAX - clamp(v, Y_MIN, Y_MAX)) / (Y_MAX - Y_MIN)) * plot.height);
  const bottom = plot.top + plot.height;

  const bands = [
    { kind: 'high', y: plot.top, height: round(y(high) - plot.top) },
    { kind: 'in', y: y(high), height: round(y(low) - y(high)) },
    { kind: 'low', y: y(low), height: round(bottom - y(low)) },
  ].map((b) => ({ ...b, x: plot.left, width: plot.width }));

  let d = '';
  let last = null;
  for (const r of readings) {
    const t = Number(r.time instanceof Date ? r.time.getTime() : r.time);
    if (!Number.isFinite(t) || !Number.isFinite(r.mgdl)) continue;
    d += `${last === null || t - last > GAP_MS ? 'M' : 'L'}${x(t)} ${y(r.mgdl)} `;
    last = t;
  }

  const { unit, step } = TICKS[range] ?? TICKS['24h'];
  const label = formatter(timeZone, unit === 'hour' ? { hour: 'numeric' } : { month: 'short', day: 'numeric' });
  const xTicks = ticks(from, to, timeZone, unit, step).map((t) => ({ x: x(t), label: label.format(t) }));
  const yTicks = [...new Set([Y_MIN, low, high, Y_MAX])].sort((a, b) => a - b).map((v) => ({ y: y(v), label: String(v) }));

  return { width, height, plot, bottom, bands, d: d.trim(), xTicks, yTicks };
}
