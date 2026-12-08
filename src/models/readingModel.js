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

// Fingerstick (manual) readings. Every query is scoped to the patient and to source = 'manual' (a literal,
// never bound), so CGM rows stay read-only and another patient's rows are never touched.
// Reading ids are bigint and stay strings end to end.

// The original error carries row values in its message and detail (I9): keep the code and constraint only.
function sanitise(err, what) {
  const out = new Error(`glucose_readings ${what} failed (${err.code ?? 'unknown'})`);
  out.code = err.code;
  out.constraint = err.constraint;
  return out;
}

async function run(what, text, params) {
  try {
    return await query(text, params);
  } catch (err) {
    throw sanitise(err, what);
  }
}

// Newest first, `limit` rows from `offset`.
export async function listManualReadings(userId, limit, offset) {
  const { rows } = await run(
    'read',
    `SELECT id, reading_time, mgdl, notes FROM glucose_readings
     WHERE user_id = $1 AND source = 'manual'
     ORDER BY reading_time DESC, id DESC LIMIT $2 OFFSET $3`,
    [userId, limit, offset],
  );
  return rows;
}

export async function getManualReading(userId, id) {
  const { rows } = await run(
    'read',
    `SELECT id, reading_time, mgdl, notes FROM glucose_readings
     WHERE id = $1 AND user_id = $2 AND source = 'manual'`,
    [id, userId],
  );
  return rows[0] ?? null;
}

// Returns the new id, or null when the same time and value is already stored (a double-clicked Save).
export async function insertManualReading(userId, { time, mgdl, notes }) {
  const { rows } = await run(
    'write',
    `INSERT INTO glucose_readings (user_id, reading_time, mgdl, source, notes)
     VALUES ($1, $2, $3, 'manual', $4)
     ON CONFLICT (user_id, reading_time, mgdl) WHERE source = 'manual' DO NOTHING
     RETURNING id`,
    [userId, time, mgdl, notes],
  );
  return rows[0]?.id ?? null;
}

// Returns rows updated (0: gone, not this patient's, or a CGM reading). A clash with another
// fingerstick throws code 23505 with constraint glucose_readings_manual_unique.
export async function updateManualReading(userId, id, { time, mgdl, notes }) {
  const { rowCount } = await run(
    'write',
    `UPDATE glucose_readings SET reading_time = $3, mgdl = $4, notes = $5
     WHERE id = $1 AND user_id = $2 AND source = 'manual'`,
    [id, userId, time, mgdl, notes],
  );
  return rowCount;
}

export async function deleteManualReading(userId, id) {
  const { rowCount } = await run(
    'write',
    `DELETE FROM glucose_readings WHERE id = $1 AND user_id = $2 AND source = 'manual'`,
    [id, userId],
  );
  return rowCount;
}
