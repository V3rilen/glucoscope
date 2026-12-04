import { Router } from 'express';
import { showAccount } from '../controllers/accountController.js';
import { requireLogin } from '../middleware/auth.js';

const router = Router();

router.get('/account', requireLogin, showAccount);

export default router;
