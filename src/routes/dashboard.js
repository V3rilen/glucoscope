import { Router } from 'express';
import { redirectToOwnDashboard, showDashboard } from '../controllers/dashboardController.js';
import { requireLogin } from '../middleware/auth.js';
import { requirePatientAccess } from '../middleware/patientAccess.js';

const router = Router();

router.get('/dashboard', requireLogin, redirectToOwnDashboard);
router.get('/patients/:id/dashboard', requireLogin, requirePatientAccess, showDashboard);

export default router;
