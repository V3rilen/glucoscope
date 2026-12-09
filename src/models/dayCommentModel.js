import { query } from './db.js';

// Day comments (T-022). Sensitive health data (I8): every query is scoped to the patient, and callers
// pass req.patient.id only, after requirePatientAccess. Comment ids are bigint and stay strings.

// The original error carries the body in its message and detail (I9): keep the code and constraint only.
async function run(what, text, params) {
  try {
    return await query(text, params);
  } catch (err) {
    const out = new Error(`day_comments ${what} failed (${err.code ?? 'unknown'})`);
    out.code = err.code;
    out.constraint = err.constraint;
    throw out;
  }
}

// One day's comments, oldest first. author_name is null when the author's account was deleted.
// `date` is 'YYYY-MM-DD'.
export async function listForDay(patientId, date) {
  const { rows } = await run(
    'read',
    `SELECT d.id, d.author_id, u.display_name AS author_name, d.body, d.created_at, d.updated_at > d.created_at AS edited
     FROM day_comments d LEFT JOIN users u ON u.id = d.author_id
     WHERE d.patient_id = $1 AND d.comment_date = $2::date
     ORDER BY d.created_at, d.id`,
    [patientId, date],
  );
  return rows;
}

// Returns the new id, or null when this author already left the same text on that day (a double click).
export async function addComment(patientId, authorId, date, body) {
  const { rows } = await run(
    'write',
    `INSERT INTO day_comments (patient_id, author_id, comment_date, body)
     VALUES ($1, $2, $3::date, $4)
     ON CONFLICT (patient_id, author_id, comment_date, md5(body)) DO NOTHING
     RETURNING id`,
    [patientId, authorId, date, body],
  );
  return rows[0]?.id ?? null;
}

// The author's own comment on this patient's days, or null. comment_date comes back as 'YYYY-MM-DD'.
export async function getOwnComment(patientId, authorId, id) {
  const { rows } = await run(
    'read',
    `SELECT id, body, to_char(comment_date, 'YYYY-MM-DD') AS date
     FROM day_comments WHERE id = $1 AND patient_id = $2 AND author_id = $3`,
    [id, patientId, authorId],
  );
  return rows[0] ?? null;
}

// Author only. Returns the comment's date, or null (0 rows). The same text as another of the author's
// comments on that day throws 23505 with constraint day_comments_once.
export async function updateComment(patientId, authorId, id, body) {
  const { rows } = await run(
    'write',
    `UPDATE day_comments SET body = $4 WHERE id = $1 AND patient_id = $2 AND author_id = $3
     RETURNING to_char(comment_date, 'YYYY-MM-DD') AS date`,
    [id, patientId, authorId, body],
  );
  return rows[0]?.date ?? null;
}

// The author, or the patient on their own days. Returns the comment's date, or null (0 rows).
export async function deleteComment(patientId, userId, id) {
  const { rows } = await run(
    'write',
    `DELETE FROM day_comments WHERE id = $1 AND patient_id = $2 AND (author_id = $3 OR patient_id = $3)
     RETURNING to_char(comment_date, 'YYYY-MM-DD') AS date`,
    [id, patientId, userId],
  );
  return rows[0]?.date ?? null;
}
