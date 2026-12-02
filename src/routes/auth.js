import { Router } from 'express';
import { showRegister, register, showLogin, login, logout } from '../controllers/authController.js';
import { requireGuest, requireLogin } from '../middleware/auth.js';
import { registerRules, loginRules } from '../middleware/validation/auth.js';

const router = Router();

router.get('/register', requireGuest, showRegister);
router.post('/register', requireGuest, registerRules, register);
router.get('/login', requireGuest, showLogin);
router.post('/login', requireGuest, loginRules, login);
router.post('/logout', requireLogin, logout);

export default router;
