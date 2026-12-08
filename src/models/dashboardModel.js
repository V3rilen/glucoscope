import { query } from './db.js';

// Health-data reads for the dashboard. Callers pass req.patient.id only (I8).

// The user's zone and target range (their own, or the site defaults). No row (a missing
// site_settings row) throws, so the page fails closed.
export async function getPatientSettings(userId) {
  const { rows } = await query(
    `SELECT u.timezone,
            COALESCE(u.target_low, s.default_target_low) AS low,
            COALESCE(u.target_high, s.default_target_high) AS high
     FROM users u CROSS JOIN site_settings s
     WHERE u.id = $1 AND s.id = 1`,
    [userId],
  );
  if (rows.length === 0) throw new Error('patient settings are missing');
  return rows[0];
}

// The newest CGM reading of any age, or null. Fingersticks are never the current reading.
export async function getLatestReading(userId) {
  const { rows } = await query(
    `SELECT reading_time, mgdl, direction FROM glucose_readings
     WHERE user_id = $1 AND source = 'cgm' ORDER BY reading_time DESC, id DESC LIMIT 1`,
    [userId],
  );
  return rows[0] ?? null;
}

// CGM and fingerstick readings in [from, to], oldest first, with their source.
export async function getReadings(userId, from, to) {
  const { rows } = await query(
    `SELECT reading_time, mgdl, source, notes FROM glucose_readings
     WHERE user_id = $1 AND reading_time >= $2 AND reading_time <= $3
     ORDER BY reading_time, id`,
    [userId, from, to],
  );
  return rows;
}

// CGM counts over the same window as getReadings (fingersticks are not counted).
// On an empty window n is 0 and avg/min/max are null.
export async function getStats(userId, from, to, low, high) {
  const { rows } = await query(
    `SELECT count(*)::int AS n, round(avg(mgdl))::int AS avg, min(mgdl) AS min, max(mgdl) AS max,
            count(*) FILTER (WHERE mgdl < $4)::int AS below,
            count(*) FILTER (WHERE mgdl > $5)::int AS above
     FROM glucose_readings
     WHERE user_id = $1 AND source = 'cgm' AND reading_time >= $2 AND reading_time <= $3`,
    [userId, from, to, low, high],
  );
  return rows[0];
}
