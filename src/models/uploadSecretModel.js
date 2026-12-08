import crypto from 'node:crypto';
import { query } from './db.js';

// upload_secret_hash never leaves this file (ADR 0004).

// xDrip+ sends the 40-char hex SHA-1 of the secret; store the SHA-256 of that string.
export function hashForStorage(sha1hex) {
  return crypto.createHash('sha256').update(sha1hex.toLowerCase(), 'ascii').digest('hex');
}

// Rethrow the code only: a 23505 detail would carry the hash (I9).
function clean(err, what) {
  const out = new Error(`upload secret ${what} failed (${err.code ?? 'unknown'})`);
  out.code = err.code;
  return out;
}

async function run(sql, params, what) {
  try {
    return (await query(sql, params)).rows;
  } catch (err) {
    throw clean(err, what);
  }
}

// Returns { id } for an active user whose secret matches, else null.
export async function findUserByUploadSecret(sha1hex) {
  const rows = await run('SELECT id FROM users WHERE upload_secret_hash = $1 AND is_active', [hashForStorage(sha1hex)], 'lookup');
  return rows[0] ? { id: rows[0].id } : null;
}

// version is updated_at in microseconds, as a string: the /account form echoes it back.
export async function hasUploadSecret(userId) {
  const rows = await run(
    'SELECT upload_secret_hash IS NOT NULL AS has, (extract(epoch FROM updated_at) * 1000000)::bigint AS version FROM users WHERE id = $1',
    [userId],
    'read',
  );
  return rows[0] ? { has: rows[0].has, version: String(rows[0].version) } : null;
}

// Returns the new plain secret (32 hex chars), or null when version is stale
// (a reload, a double tap, an old tab). Any UPDATE users makes the version stale.
export async function replaceUploadSecret(userId, version) {
  const secret = crypto.randomBytes(16).toString('hex');
  const sha1 = crypto.createHash('sha1').update(secret, 'utf8').digest('hex');
  const rows = await run(
    'UPDATE users SET upload_secret_hash = $2 WHERE id = $1 AND is_active AND (extract(epoch FROM updated_at) * 1000000)::bigint = $3 RETURNING id',
    [userId, hashForStorage(sha1), version],
    'write',
  );
  return rows.length ? secret : null;
}

// Admin revoke (T-017). Returns rows updated: 0 when the account is gone.
export async function revokeUploadSecret(userId) {
  try {
    return (await query('UPDATE users SET upload_secret_hash = NULL WHERE id = $1', [userId])).rowCount;
  } catch (err) {
    throw clean(err, 'revoke');
  }
}
