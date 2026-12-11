import { Router } from 'express';
import { showHome, showHealth } from '../controllers/homeController.js';
import authRoutes from './auth.js';
import accountRoutes from './account.js';
import dashboardRoutes from './dashboard.js';
import readingRoutes from './readings.js';
import adminRoutes from './admin.js';
import sharingRoutes from './sharing.js';
import commentRoutes from './comments.js';
import articleRoutes from './articles.js';
import ticketRoutes from './tickets.js';

const router = Router();

router.get('/', showHome);
router.get('/health', showHealth);
router.use(authRoutes);
router.use(accountRoutes);
router.use(dashboardRoutes);
router.use(readingRoutes);
router.use(adminRoutes);
router.use(sharingRoutes);
router.use(commentRoutes);
router.use(articleRoutes);
router.use(ticketRoutes);

export default router;
