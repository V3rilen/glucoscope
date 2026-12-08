import bcrypt from 'bcryptjs';
import { query } from './db.js';

// password_hash never leaves this file.
const COST = 12;
export const MAX_PASSWORD_BYTES = 72;
export const MIN_PASSWORD_BYTES = 8;

// A precomputed cost-12 bcryptjs hash (of a throwaway string), so an unknown email costs the same compare.
export const DUMMY_HASH = '$2b$12$3JY.RaxCo5grDyK7YHPZD.b4nx7nrOJQKptKdUVE5PjBXjCmo7WPS';

export class DuplicateEmailError extends Error {}

// bcryptjs silently truncates past 72 bytes, so refuse here too.
function checkPassword(password) {
  const bytes = Buffer.byteLength(password, 'utf8');
  if (bytes < MIN_PASSWORD_BYTES || bytes > MAX_PASSWORD_BYTES) {
    throw new RangeError(`Password must be ${MIN_PASSWORD_BYTES} to ${MAX_PASSWORD_BYTES} bytes`);
  }
}

export async function createUser({ email, password, displayName }) {
  checkPassword(password);
  const hash = await bcrypt.hash(password, COST);
  try {
    const { rows } = await query(
      "INSERT INTO users (email, password_hash, display_name, role_id) VALUES ($1, $2, $3, (SELECT id FROM roles WHERE name = 'user')) RETURNING id",
      [email, hash, displayName],
    );
    return rows[0].id;
  } catch (err) {
    if (err.code === '23505' && err.constraint === 'users_email_lower_key') throw new DuplicateEmailError();
    // Rethrow code and constraint only: the original carries the email, name and hash (I9).
    const clean = new Error(`users write failed (${err.code ?? 'unknown'}${err.constraint ? `, ${err.constraint}` : ''})`);
    clean.code = err.code;
    throw clean;
  }
}

// Returns { id } when the credentials are right and the account is active, else null.
// compare always runs once, before the is_active branch.
export async function verifyLogin(email, password) {
  let rows;
  try {
    ({ rows } = await query(
      'SELECT id, password_hash, is_active FROM users WHERE lower(email) = lower($1)',
      [email],
    ));
  } catch (err) {
    const clean = new Error(`users read failed (${err.code ?? 'unknown'})`);
    clean.code = err.code;
    throw clean;
  }
  const user = rows[0];
  const matches = await bcrypt.compare(
    Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES ? '' : password,
    user ? user.password_hash : DUMMY_HASH,
  );
  return user && matches && user.is_active ? { id: user.id } : null;
}

// The signed-in user for loadUser, or null when the row is gone. Never selects password_hash.
export async function findSessionUser(id) {
  const { rows } = await query(
    'SELECT u.id, u.display_name, u.email, r.name AS role, u.is_active FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1',
    [id],
  );
  return rows[0] ?? null;
}

// The stored zone, as written (callers pass it through safeZone before formatting).
export async function getTimezone(userId) {
  const { rows } = await query('SELECT timezone FROM users WHERE id = $1', [userId]);
  return rows[0]?.timezone ?? null;
}

// Returns the number of rows updated: 0 when the account was deactivated mid-request.
export async function updateTimezone(userId, timezone) {
  try {
    const { rowCount } = await query('UPDATE users SET timezone = $2 WHERE id = $1 AND is_active', [userId, timezone]);
    return rowCount;
  } catch (err) {
    // A users_timezone_check failure carries the whole row in its detail (I9).
    const clean = new Error(`users write failed (${err.code ?? 'unknown'}${err.constraint ? `, ${err.constraint}` : ''})`);
    clean.code = err.code;
    throw clean;
  }
}
