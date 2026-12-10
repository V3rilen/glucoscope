import { query } from './db.js';

// Caregiver links (T-022). Every status change is one statement: the UPDATE (or INSERT) feeds the
// history INSERT through a CTE, so the change and its history row commit together. Status values are
// literals in the SQL, never bound. The actor rule is in the WHERE clause, so the wrong person, the
// wrong state or a repeat changes 0 rows.

// The original error can carry an email or row values in its message and detail (I9).
async function run(what, text, params) {
  try {
    return await query(text, params);
  } catch (err) {
    const out = new Error(`care_links ${what} failed (${err.code ?? 'unknown'})`);
    out.code = err.code;
    out.constraint = err.constraint;
    throw out;
  }
}

// Creates a pending link when the email is another active account with no open link to this patient.
// Returns true when a link was created. Callers must reply the same way either way (no account discovery).
export async function invite(patientId, email) {
  const { rowCount } = await run(
    'invite',
    `WITH l AS (
       INSERT INTO care_links (patient_id, caregiver_id, status)
       SELECT $1::int, id, 'pending' FROM users
       WHERE lower(email) = lower($2) AND is_active AND id <> $1::int
       ON CONFLICT (patient_id, caregiver_id) WHERE status IN ('pending', 'accepted') DO NOTHING
       RETURNING id
     )
     INSERT INTO care_link_history (care_link_id, from_status, to_status, changed_by)
     SELECT id, NULL, 'pending', $1::int FROM l`,
    [patientId, email],
  );
  return rowCount === 1;
}

// One statement per transition; the actor rule names who may make it.
const TRANSITIONS = Object.freeze({
  accept: { from: 'pending', to: 'accepted', actor: 'caregiver_id = $2' },
  decline: { from: 'pending', to: 'declined', actor: 'caregiver_id = $2' },
  cancel: { from: 'pending', to: 'cancelled', actor: 'patient_id = $2' },
  revoke: { from: 'accepted', to: 'revoked', actor: '(patient_id = $2 OR caregiver_id = $2)' },
});
export const ACTIONS = Object.freeze(Object.keys(TRANSITIONS));

// Returns true when the status changed. `action` must be one of ACTIONS (checked by the router).
export async function transition(action, linkId, userId) {
  if (!Object.hasOwn(TRANSITIONS, action)) throw new Error('unknown care link action');
  const t = TRANSITIONS[action];
  const { rowCount } = await run(
    action,
    `WITH u AS (
       UPDATE care_links SET status = '${t.to}'
       WHERE id = $1 AND status = '${t.from}' AND ${t.actor}
       RETURNING id
     )
     INSERT INTO care_link_history (care_link_id, from_status, to_status, changed_by)
     SELECT id, '${t.from}', '${t.to}', $2 FROM u`,
    [linkId, userId],
  );
  return rowCount === 1;
}

// The Sharing page: links where the user is the patient (outgoing) or the caregiver (incoming).
// Callers show the caregiver's name on outgoing links only when the status is accepted or revoked
// (revoked comes only from accepted), so an invite never reveals the invitee's name
// (accepted gap: the row itself shows the account exists).
export async function listForUser(userId) {
  const { rows } = await run(
    'read',
    `SELECT l.id, l.status, l.patient_id, l.caregiver_id, l.updated_at,
            p.display_name AS patient_name, p.email AS patient_email,
            c.display_name AS caregiver_name, c.email AS caregiver_email
     FROM care_links l
     JOIN users p ON p.id = l.patient_id
     JOIN users c ON c.id = l.caregiver_id
     WHERE l.patient_id = $1 OR l.caregiver_id = $1
     ORDER BY l.created_at DESC, l.id DESC`,
    [userId],
  );
  return rows;
}

// One link and its history, only for the two people on it; null otherwise.
export async function getForUser(linkId, userId) {
  const { rows } = await run(
    'read',
    `SELECT l.id, l.status, l.patient_id, l.caregiver_id,
            p.display_name AS patient_name, p.email AS patient_email,
            c.display_name AS caregiver_name, c.email AS caregiver_email
     FROM care_links l
     JOIN users p ON p.id = l.patient_id
     JOIN users c ON c.id = l.caregiver_id
     WHERE l.id = $1 AND (l.patient_id = $2 OR l.caregiver_id = $2)`,
    [linkId, userId],
  );
  if (!rows[0]) return null;
  const history = await run(
    'read',
    `SELECT h.from_status, h.to_status, h.changed_by, h.changed_at
     FROM care_link_history h
     WHERE h.care_link_id = $1
     ORDER BY h.changed_at, h.id`,
    [linkId],
  );
  return { ...rows[0], history: history.rows };
}

// The caregiver check for requirePatientAccess: the patient's display name when an accepted link
// exists from patientId to caregiverId and the patient is active; null otherwise.
export async function findAcceptedPatient(patientId, caregiverId) {
  const { rows } = await run(
    'read',
    `SELECT p.display_name FROM care_links l JOIN users p ON p.id = l.patient_id
     WHERE l.patient_id = $1 AND l.caregiver_id = $2 AND l.status = 'accepted' AND p.is_active`,
    [patientId, caregiverId],
  );
  return rows[0]?.display_name ?? null;
}

export async function countPendingInvites(caregiverId) {
  const { rows } = await run(
    'read',
    `SELECT count(*)::int AS n FROM care_links WHERE caregiver_id = $1 AND status = 'pending'`,
    [caregiverId],
  );
  return rows[0].n;
}

// T-024: the R44 picker. Active patients with an accepted link to this caregiver, and whether each
// patient's list already holds this article (from any clinician).
export async function listAcceptedPatients(caregiverId, articleId) {
  const { rows } = await run(
    'read',
    `SELECT p.id, p.display_name, p.email,
            EXISTS (SELECT 1 FROM article_recommendations r WHERE r.patient_id = p.id AND r.article_id = $2) AS recommended
     FROM care_links l JOIN users p ON p.id = l.patient_id
     WHERE l.caregiver_id = $1 AND l.status = 'accepted' AND p.is_active
     ORDER BY p.display_name, p.id`,
    [caregiverId, articleId],
  );
  return rows;
}
