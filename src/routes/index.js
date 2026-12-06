import { Router } from 'express';
import { showHome, showHealth } from '../controllers/homeController.js';
import authRoutes from './auth.js';
import accountRoutes from './account.js';
import dashboardRoutes from './dashboard.js';

const router = Router();

router.get('/', showHome);
router.get('/health', showHealth);
router.use(authRoutes);
router.use(accountRoutes);
router.use(dashboardRoutes);

export default router;
