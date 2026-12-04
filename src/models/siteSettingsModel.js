import { query } from './db.js';

// A missing row is an error (data-model.md § 2), so callers fail closed.
export async function isRegistrationOpen() {
  const { rows } = await query('SELECT registration_open FROM site_settings WHERE id = 1');
  if (rows.length === 0) throw new Error('site_settings row is missing');
  return rows[0].registration_open === true;
}
