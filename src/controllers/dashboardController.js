import { getPatientSettings, getLatestReading, getReadings, getStats } from '../models/dashboardModel.js';
import { countPendingInvites } from '../models/careLinkModel.js';
import { RANGES, isRange, readRange, safeZone, describeAge, formatDayClock, localDate } from '../lib/time.js';
import { buildChart } from '../lib/chart.js';

const STALE_MS = 15 * 60000;

const DIRECTIONS = new Map([
  ['DoubleUp', { glyph: '⇈', text: 'rising quickly' }],
  ['SingleUp', { glyph: '↑', text: 'rising' }],
  ['FortyFiveUp', { glyph: '↗', text: 'rising slowly' }],
  ['Flat', { glyph: '→', text: 'steady' }],
  ['FortyFiveDown', { glyph: '↘', text: 'falling slowly' }],
  ['SingleDown', { glyph: '↓', text: 'falling' }],
  ['DoubleDown', { glyph: '⇊', text: 'falling quickly' }],
]);

// One in-range rule everywhere: low <= mgdl <= high (the SQL counts < low and > high).
function classify(mgdl, low, high) {
  if (mgdl < low) return { key: 'low', label: 'Low' };
  if (mgdl > high) return { key: 'high', label: 'High' };
  return { key: 'in', label: 'In range' };
}

const percent = (count, n) => Math.round((100 * count) / n);

// The Location is built from the user's id and the allowlisted range only.
export function redirectToOwnDashboard(req, res) {
  const query = isRange(req.query.range) ? `?range=${req.query.range}` : '';
  res.redirect(302, `/patients/${req.user.id}/dashboard${query}`);
}

export async function showDashboard(req, res, next) {
  try {
    const patientId = req.patient.id;
    const now = new Date();
    const rangeKey = readRange(req.query.range);
    const range = RANGES.get(rangeKey);
    const from = new Date(now.getTime() - range.ms);

    const settings = await getPatientSettings(patientId);
    const zone = safeZone(settings.timezone);
    const { low, high } = settings;
    const [latest, readings, stats] = await Promise.all([
      getLatestReading(patientId),
      getReadings(patientId, from, now),
      getStats(patientId, from, now, low, high),
    ]);

    const base = `/patients/${patientId}/dashboard`;
    const { isOwner } = req.patient;
    const view = {
      title: 'Dashboard',
      isOwner,
      patientName: req.patient.name,
      // The invite count is the viewer's own; never shown on a dashboard viewed as a caregiver (T-022).
      inviteCount: isOwner ? await countPendingInvites(patientId) : 0,
      commentsHref: `/patients/${patientId}/days/${localDate(now, zone)}`,
      readingsHref: `/patients/${patientId}/readings`,
      zone,
      low,
      high,
      rangeLabel: range.label,
      ranges: [...RANGES].map(([key, r]) => ({ href: `${base}?range=${key}`, label: r.label, current: key === rangeKey })),
      current: null,
      stats: null,
      chart: null,
      fingerstickCount: 0,
    };

    if (latest) {
      view.current = {
        mgdl: latest.mgdl,
        class: classify(latest.mgdl, low, high),
        arrow: DIRECTIONS.get(latest.direction) ?? null,
        age: describeAge(latest.reading_time, now, zone),
        stale: now - latest.reading_time > STALE_MS,
      };
    }

    if (stats.n > 0) {
      view.stats = {
        ...stats,
        inRange: percent(stats.n - stats.below - stats.above, stats.n),
        belowPct: percent(stats.below, stats.n),
        abovePct: percent(stats.above, stats.n),
      };
    }

    // The line is CGM; fingersticks are dots. The chart shows when the window has either.
    const point = (r) => ({ time: r.reading_time, mgdl: r.mgdl });
    const cgm = readings.filter((r) => r.source === 'cgm').map(point);
    // Each dot's hover text: value, local time, then the notes on their own line.
    const fingersticks = readings
      .filter((r) => r.source === 'manual')
      .map((r) => ({
        ...point(r),
        label: [`${r.mgdl} mg/dL, ${formatDayClock(r.reading_time, zone)}`, r.notes].filter(Boolean).join('\n'),
      }));
    view.fingerstickCount = fingersticks.length;
    if (cgm.length + fingersticks.length > 0) {
      view.chart = buildChart({
        readings: cgm,
        fingersticks,
        from: from.getTime(),
        to: now.getTime(),
        low,
        high,
        timeZone: zone,
        range: rangeKey,
      });
    }

    return res.render('pages/dashboard', view);
  } catch (err) {
    return next(err);
  }
}
