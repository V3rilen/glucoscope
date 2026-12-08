import { query } from './db.js';

// Admin user management (T-017). Account metadata only: never health data, password_hash or
// upload_secret_hash (named columns only; the secret lives in uploadSecretModel.js, ADR 0004).

export const ROLE_NAMES = Object.freeze(['admin', 'clinician', 'user']);

const COLUMNS = 'u.id, u.display_name, u.email, r.name AS role, u.is_active, u.created_at';

// Rethrow the code and constraint only: errors can carry the search text or a row (I9).
async function run(sql, params, what) {
  try {
    return await query(sql, params);
  } catch (err) {
    const out = new Error(`admin ${what} failed (${err.code ?? 'unknown'}${err.constraint ? `, ${err.constraint}` : ''})`);
    out.code = err.code;
    throw out;
  }
}

// Backslash first, so the escapes added for % and _ are not escaped again.
const likePattern = (q) => `%${q.replace(/\\/g, '\\\\').replace(/[%_]/g, '\\$&')}%`;

// q: a trimmed search string or null. Newest accounts first.
export async function listUsers({ q, limit, offset }) {
  const params = [limit, offset];
  let where = '';
  if (q) {
    params.push(likePattern(q));
    where = "WHERE u.email ILIKE $3 ESCAPE '\\' OR u.display_name ILIKE $3 ESCAPE '\\'";
  }
  const { rows } = await run(
    `SELECT ${COLUMNS} FROM users u JOIN roles r ON r.id = u.role_id ${where} ORDER BY u.created_at DESC, u.id DESC LIMIT $1 OFFSET $2`,
    params,
    'list',
  );
  return rows;
}

export async function getUser(id) {
  const { rows } = await run(`SELECT ${COLUMNS} FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [id], 'read');
  return rows[0] ?? null;
}

// Each write returns rows changed: 0 when the account is gone. Callers check roleName against ROLE_NAMES.
export async function setRole(id, roleName) {
  return (await run('UPDATE users SET role_id = (SELECT id FROM roles WHERE name = $2) WHERE id = $1', [id, roleName], 'role update')).rowCount;
}

export async function setActive(id, active) {
  return (await run('UPDATE users SET is_active = $2 WHERE id = $1', [id, active], 'status update')).rowCount;
}

// readings, events cascade (data-model.md § 2).
export async function deleteUser(id) {
  return (await run('DELETE FROM users WHERE id = $1', [id], 'delete')).rowCount;
}
