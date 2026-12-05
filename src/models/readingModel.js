import { query } from './db.js';

// Inserts CGM readings, skipping ones already stored. Returns the number inserted.
// Every value already satisfies the table's CHECKs (parseEntries), and readings are
// sorted by time so overlapping uploads lock rows in the same order.
export async function insertCgmReadings(userId, readings) {
  if (readings.length === 0) return 0;
  try {
    const { rowCount } = await query(
      `INSERT INTO glucose_readings (user_id, reading_time, mgdl, source, direction, device, noise)
       SELECT $1::int, timestamptz 'epoch' + t * interval '1 millisecond', m, 'cgm', d, dv, n
       FROM unnest($2::bigint[], $3::int[], $4::text[], $5::text[], $6::int[]) AS x(t, m, d, dv, n)
       ON CONFLICT (user_id, reading_time) WHERE source = 'cgm' DO NOTHING`,
      [
        userId,
        readings.map((r) => String(r.date)),
        readings.map((r) => r.sgv),
        readings.map((r) => r.direction),
        readings.map((r) => r.device),
        readings.map((r) => r.noise),
      ],
    );
    return rowCount;
  } catch (err) {
    // The original carries row values in its message and detail (I9).
    const out = new Error(`glucose_readings write failed (${err.code ?? 'unknown'})`);
    out.code = err.code;
    throw out;
  }
}
