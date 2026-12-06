import { Router } from 'express';
import { showAccount, createUploadSecret, saveTimezone } from '../controllers/accountController.js';
import { requireLogin } from '../middleware/auth.js';

const router = Router();

router.get('/account', requireLogin, showAccount);
router.post('/account/upload-secret', requireLogin, createUploadSecret);
router.post('/account/timezone', requireLogin, saveTimezone);

export default router;
