import { Router } from 'express';
import {
  requireReadingId,
  listReadings,
  newReading,
  createReading,
  editReading,
  updateReading,
  deleteReading,
} from '../controllers/readingsController.js';
import { requireLogin } from '../middleware/auth.js';
import { requirePatientAccess, requireOwner } from '../middleware/patientAccess.js';
import { readingRules } from '../middleware/validation/readings.js';

// R18–R23: fingerstick readings. Every route runs requirePatientAccess (I8). R18 is readable by an
// accepted caregiver (T-022); R19–R23 add, change and delete health data, so they are owner-only:
// requireOwner runs before any id check or validation, so a caregiver always gets the 404.
const router = Router();
const patient = [requireLogin, requirePatientAccess];
const owner = [...patient, requireOwner];
const reading = [...owner, requireReadingId];

router.get('/patients/:id/readings', ...patient, listReadings);
router.get('/patients/:id/readings/new', ...owner, newReading);
router.post('/patients/:id/readings', ...owner, readingRules, createReading);
router.get('/patients/:id/readings/:readingId/edit', ...reading, editReading);
router.post('/patients/:id/readings/:readingId', ...reading, readingRules, updateReading);
router.post('/patients/:id/readings/:readingId/delete', ...reading, deleteReading);

export default router;
