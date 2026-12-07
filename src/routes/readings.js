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
import { requirePatientAccess } from '../middleware/patientAccess.js';
import { readingRules } from '../middleware/validation/readings.js';

// R18–R23: fingerstick readings. Every route runs requirePatientAccess (I8); these write health data,
// so they must stay owner-only when the caregiver task widens requirePatientAccess.
const router = Router();
const patient = [requireLogin, requirePatientAccess];
const reading = [...patient, requireReadingId];

router.get('/patients/:id/readings', ...patient, listReadings);
router.get('/patients/:id/readings/new', ...patient, newReading);
router.post('/patients/:id/readings', ...patient, readingRules, createReading);
router.get('/patients/:id/readings/:readingId/edit', ...reading, editReading);
router.post('/patients/:id/readings/:readingId', ...reading, readingRules, updateReading);
router.post('/patients/:id/readings/:readingId/delete', ...reading, deleteReading);

export default router;
