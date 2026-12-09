import { notFound } from './errorHandler.js';
import { findAcceptedPatient } from '../models/careLinkModel.js';

const MAX_INT = 2147483647;

// I8: health data is shown only to its owner and to an accepted caregiver (T-022). No role bypass
// (admins and clinicians included): only an accepted care_links row grants access.
// Every refusal is the normal 404, with no health-data query, so the route does not reveal which ids are accounts.
// Your own id runs no query; another id runs one care_links query (accepted link, active patient).
// Controllers read health data only through req.patient.id.
export async function requirePatientAccess(req, res, next) {
  try {
    const raw = req.params.id;
    if (typeof raw === 'string' && /^[1-9]\d{0,9}$/.test(raw)) {
      const id = Number(raw);
      if (id <= MAX_INT) {
        if (id === req.user.id) {
          req.patient = { id, isOwner: true, name: req.user.displayName };
          return next();
        }
        const name = await findAcceptedPatient(id, req.user.id);
        if (name !== null) {
          req.patient = { id, isOwner: false, name };
          return next();
        }
      }
    }
    return notFound(req, res, next);
  } catch (err) {
    return next(err);
  }
}

// Owner-only routes (the fingerstick writes R19–R23): a caregiver gets the same 404, before any validation.
export function requireOwner(req, res, next) {
  if (req.patient?.isOwner) return next();
  return notFound(req, res, next);
}
