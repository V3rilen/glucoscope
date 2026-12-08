import { notFound } from './errorHandler.js';

const MAX_INT = 2147483647;

// I8: health data is shown only to its owner. No role bypass (admins and clinicians included).
// Every refusal is the normal 404, with no query, so the route does not reveal which ids are accounts.
// The caregiver task adds the accepted care_links case here, and only here. The fingerstick write
// routes (R19–R23, src/routes/readings.js) must then stay owner-only.
// Controllers read health data only through req.patient.id.
export function requirePatientAccess(req, res, next) {
  const raw = req.params.id;
  if (typeof raw === 'string' && /^[1-9]\d{0,9}$/.test(raw)) {
    const id = Number(raw);
    if (id <= MAX_INT && id === req.user.id) {
      req.patient = { id };
      return next();
    }
  }
  return notFound(req, res, next);
}
