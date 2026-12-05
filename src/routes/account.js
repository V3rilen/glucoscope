import { Router } from 'express';
import { showAccount, createUploadSecret } from '../controllers/accountController.js';
import { requireLogin } from '../middleware/auth.js';

const router = Router();

router.get('/account', requireLogin, showAccount);
router.post('/account/upload-secret', requireLogin, createUploadSecret);

export default router;
