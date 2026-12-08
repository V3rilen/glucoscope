import { Router } from 'express';
import {
  requireUserId,
  refuseSelf,
  listAccounts,
  showAccount,
  changeRole,
  disableAccount,
  enableAccount,
  revokeSecret,
  deleteAccount,
} from '../controllers/adminController.js';
import { requireRole } from '../middleware/auth.js';

// R24–R30 (T-017). The gate covers every /admin path, unknown ones included, before any :userId check.
const router = Router();
router.use('/admin', requireRole('admin'));

const write = [requireUserId, refuseSelf];
router.get('/admin/users', listAccounts);
router.get('/admin/users/:userId', requireUserId, showAccount);
router.post('/admin/users/:userId/role', ...write, changeRole);
router.post('/admin/users/:userId/disable', ...write, disableAccount);
router.post('/admin/users/:userId/enable', ...write, enableAccount);
router.post('/admin/users/:userId/upload-secret/revoke', ...write, revokeSecret);
router.post('/admin/users/:userId/delete', ...write, deleteAccount);

export default router;
