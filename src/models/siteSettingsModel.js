import { query } from './db.js';

// A missing row is an error (data-model.md § 2), so callers fail closed.
const MISSING = 'site_settings row is missing';

export async function isRegistrationOpen() {
  const { rows } = await query('SELECT registration_open FROM site_settings WHERE id = 1');
  if (rows.length === 0) throw new Error(MISSING);
  return rows[0].registration_open === true;
}

// T-027: the six admin-editable defaults. Throws when the row is missing.
export async function getSettings() {
  const { rows } = await query(
    `SELECT default_units, default_target_low, default_target_high, urgent_low, urgent_high, registration_open
     FROM site_settings WHERE id = 1`,
  );
  if (rows.length === 0) throw new Error(MISSING);
  return rows[0];
}

// T-027: one UPDATE of the single row, never an insert, so a missing row fails closed instead of being recreated.
// Callers pass six already-validated values; updated_at is kept by the trigger.
export async function updateSettings({ units, targetLow, targetHigh, urgentLow, urgentHigh, registrationOpen }) {
  const { rowCount } = await query(
    `UPDATE site_settings
     SET default_units = $1, default_target_low = $2, default_target_high = $3,
         urgent_low = $4, urgent_high = $5, registration_open = $6
     WHERE id = 1`,
    [units, targetLow, targetHigh, urgentLow, urgentHigh, registrationOpen === true],
  );
  if (rowCount === 0) throw new Error(MISSING);
}
