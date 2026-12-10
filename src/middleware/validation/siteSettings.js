// T-027 site settings form. Fixed copy (I10). Mirrors the site_settings CHECKs (0001_initial_schema.sql);
// thresholds are whole mg/dL whatever the units choice (the units setting only changes display).
export const UNITS = Object.freeze(['mgdl', 'mmol']);

export const FIELDS = Object.freeze({
  default_target_low: { min: 40, max: 300, label: 'Target low' },
  default_target_high: { min: 40, max: 400, label: 'Target high' },
  urgent_low: { min: 20, max: 300, label: 'Urgent low' },
  urgent_high: { min: 40, max: 600, label: 'Urgent high' },
});

export const COPY = {
  units: 'Choose mg/dL or mmol/L.',
  registration: 'Use the checkbox to allow or stop new accounts.',
  range: (f) => `${FIELDS[f].label} must be a whole number of mg/dL from ${FIELDS[f].min} to ${FIELDS[f].max}.`,
  urgentLowOrder: 'Urgent low must be lower than target low.',
  targetOrder: 'Target low must be lower than target high.',
  urgentHighOrder: 'Target high must be lower than urgent high.',
};

const str = (v) => (typeof v === 'string' && !v.includes('\0') ? v : '');

// Returns { ok, errors: { field: message }, values (for re-render), settings (for the model, only when ok) }.
// A repeated field arrives as an array and counts as invalid.
export function readSettings(body) {
  const b = body ?? {};
  const errors = {};
  const nums = {};
  for (const [field, { min, max }] of Object.entries(FIELDS)) {
    const raw = b[field];
    const n = typeof raw === 'string' && /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
    if (Number.isInteger(n) && n >= min && n <= max) nums[field] = n;
    else errors[field] = COPY.range(field);
  }
  if (!UNITS.includes(b.default_units)) errors.default_units = COPY.units;
  const reg = b.registration_open;
  if (reg !== undefined && reg !== 'on') errors.registration_open = COPY.registration;

  if (Object.keys(nums).length === 4) {
    if (nums.urgent_low >= nums.default_target_low) errors.urgent_low = COPY.urgentLowOrder;
    if (nums.default_target_low >= nums.default_target_high) errors.default_target_low = COPY.targetOrder;
    if (nums.default_target_high >= nums.urgent_high) errors.default_target_high = COPY.urgentHighOrder;
  }

  const ok = Object.keys(errors).length === 0;
  return {
    ok,
    errors,
    values: {
      default_units: UNITS.includes(b.default_units) ? b.default_units : 'mgdl',
      default_target_low: str(b.default_target_low),
      default_target_high: str(b.default_target_high),
      urgent_low: str(b.urgent_low),
      urgent_high: str(b.urgent_high),
      registration_open: reg === 'on',
    },
    settings: ok
      ? {
          units: b.default_units,
          targetLow: nums.default_target_low,
          targetHigh: nums.default_target_high,
          urgentLow: nums.urgent_low,
          urgentHigh: nums.urgent_high,
          registrationOpen: reg === 'on',
        }
      : null,
  };
}
