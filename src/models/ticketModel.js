import { query } from './db.js';

// Support tickets (T-028). A ticket moves open → in_progress → completed | wont_complete; no person is
// assigned. Every status change is one statement: the UPDATE feeds the ticket_history INSERT through a
// CTE, so the change and its history row commit together. Status values come from a fixed in-code table,
// never from request data; only ids and text are bound.

// The original error can carry the subject or a message body in its message and detail (I9).
async function run(what, text, params) {
  try {
    return await query(text, params);
  } catch (err) {
    const out = new Error(`support_tickets ${what} failed (${err.code ?? 'unknown'})`);
    out.code = err.code;
    out.constraint = err.constraint;
    throw out;
  }
}

export const STATUSES = Object.freeze(['open', 'in_progress', 'completed', 'wont_complete']);
export const CATEGORIES = Object.freeze(['bug', 'feature', 'help']);
const ACTIVE = `('open', 'in_progress')`;

// Files a ticket: the ticket, its first message and its history row in one statement.
// Returns { id, created: true }; a double submit (an active ticket with the same user, category and
// subject) stores nothing and returns { id: <that ticket>, created: false }, or { id: null } when it
// closed in that instant.
export async function fileTicket(userId, { category, subject, body }) {
  const { rows } = await run(
    'file',
    `WITH t AS (
       INSERT INTO support_tickets (user_id, category, subject) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, category, subject) WHERE status IN ('open', 'in_progress') DO NOTHING
       RETURNING id
     ), m AS (
       INSERT INTO ticket_messages (ticket_id, author_id, body) SELECT id, $1, $4 FROM t
       RETURNING ticket_id
     )
     INSERT INTO ticket_history (ticket_id, from_status, to_status, changed_by)
     SELECT ticket_id, NULL, 'open', $1 FROM m
     RETURNING ticket_id`,
    [userId, category, subject, body],
  );
  if (rows[0]) return { id: rows[0].ticket_id, created: true };
  const found = await run(
    'read',
    `SELECT id FROM support_tickets
     WHERE user_id = $1 AND category = $2 AND subject = $3 AND status IN ${ACTIVE}`,
    [userId, category, subject],
  );
  return { id: found.rows[0]?.id ?? null, created: false };
}

// R58: the user's own tickets, newest first.
export async function listForUser(userId) {
  const { rows } = await run(
    'read',
    `SELECT id, category, subject, status, created_at FROM support_tickets
     WHERE user_id = $1 ORDER BY created_at DESC, id DESC`,
    [userId],
  );
  return rows;
}

// R63: every ticket, optionally one status (callers check it against STATUSES), newest first.
export async function listAll({ status, limit, offset }) {
  const { rows } = await run(
    'read',
    `SELECT t.id, t.category, t.subject, t.status, t.created_at, u.display_name AS filer_name
     FROM support_tickets t JOIN users u ON u.id = t.user_id
     WHERE ($1::text IS NULL OR t.status = $1)
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT $2 OFFSET $3`,
    [status ?? null, limit, offset],
  );
  return rows;
}

// One ticket with its messages and history. With filerId, only that user's ticket (R61, R62); null for
// anyone else. Without it, any ticket (admins, R64).
export async function getTicket(ticketId, filerId = null) {
  const { rows } = await run(
    'read',
    `SELECT t.id, t.user_id, t.category, t.subject, t.status, t.created_at,
            u.display_name AS filer_name, u.email AS filer_email
     FROM support_tickets t JOIN users u ON u.id = t.user_id
     WHERE t.id = $1 AND ($2::int IS NULL OR t.user_id = $2)`,
    [ticketId, filerId],
  );
  if (!rows[0]) return null;
  const [messages, history] = await Promise.all([
    run(
      'read',
      `SELECT m.author_id, a.display_name AS author_name, r.name AS author_role, m.body, m.created_at
       FROM ticket_messages m LEFT JOIN users a ON a.id = m.author_id LEFT JOIN roles r ON r.id = a.role_id
       WHERE m.ticket_id = $1 ORDER BY m.created_at, m.id`,
      [ticketId],
    ),
    run(
      'read',
      `SELECT h.to_status, h.changed_by, c.display_name AS changed_by_name, h.changed_at
       FROM ticket_history h LEFT JOIN users c ON c.id = h.changed_by
       WHERE h.ticket_id = $1 ORDER BY h.changed_at, h.id`,
      [ticketId],
    ),
  ]);
  return { ...rows[0], messages: messages.rows, history: history.rows };
}

// Adds a reply while the ticket is active. With filerId, only on that user's own ticket.
// Returns 'sent' (stored, or an identical reply already stored: a double submit) or 'closed'.
export async function addMessage(ticketId, authorId, body, filerId = null) {
  const { rowCount } = await run(
    'reply',
    `INSERT INTO ticket_messages (ticket_id, author_id, body)
     SELECT id, $2, $3 FROM support_tickets
     WHERE id = $1 AND status IN ${ACTIVE} AND ($4::int IS NULL OR user_id = $4)
     ON CONFLICT (ticket_id, author_id, md5(body)) DO NOTHING`,
    [ticketId, authorId, body, filerId],
  );
  if (rowCount === 1) return 'sent';
  // 0 rows: a duplicate of a stored reply, or the ticket closed since the caller loaded it.
  const { rows } = await run('read', `SELECT status IN ${ACTIVE} AS active FROM support_tickets WHERE id = $1`, [ticketId]);
  return rows[0]?.active ? 'sent' : 'closed';
}

// The admin status changes. Each locks the row and reads its old status in the same statement, so a
// change with two source states still records the right from_status, and a stale or repeated one changes 0 rows.
const TRANSITIONS = Object.freeze({
  start: { from: `('open')`, to: 'in_progress' },
  complete: { from: `('in_progress')`, to: 'completed' },
  'wont-complete': { from: `('open', 'in_progress')`, to: 'wont_complete' },
});
export const ACTIONS = Object.freeze(Object.keys(TRANSITIONS));

// Returns true when the status changed. `action` must be one of ACTIONS (the router registers only those).
export async function transition(action, ticketId, adminId) {
  if (!Object.hasOwn(TRANSITIONS, action)) throw new Error('unknown ticket action');
  const t = TRANSITIONS[action];
  const { rowCount } = await run(
    action,
    `WITH o AS (
       SELECT id, status FROM support_tickets WHERE id = $1 AND status IN ${t.from} FOR UPDATE
     ), u AS (
       UPDATE support_tickets s SET status = '${t.to}' FROM o WHERE s.id = o.id
       RETURNING s.id, o.status AS from_status
     )
     INSERT INTO ticket_history (ticket_id, from_status, to_status, changed_by)
     SELECT id, from_status, '${t.to}', $2 FROM u`,
    [ticketId, adminId],
  );
  return rowCount === 1;
}
