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
  showSettings,
  saveSettings,
} from '../controllers/adminController.js';
import { requireTicketId, listTickets, showTicket, reply, changeTicket } from '../controllers/ticketsController.js';
import { ACTIONS } from '../models/ticketModel.js';
import { requireRole } from '../middleware/auth.js';
import { messageRules } from '../middleware/validation/tickets.js';

// R24–R30 (T-017), R56–R57 (T-027), R63–R67 (T-028). The gate covers every /admin path, unknown ones included, before any :userId check.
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

router.get('/admin/settings', showSettings);
router.post('/admin/settings', saveSettings);

router.get('/admin/tickets', listTickets);
router.get('/admin/tickets/:ticketId', requireTicketId, showTicket({ admin: true }));
router.post('/admin/tickets/:ticketId/messages', requireTicketId, messageRules, reply({ admin: true }));
for (const action of ACTIONS) {
  router.post(`/admin/tickets/:ticketId/${action}`, requireTicketId, changeTicket(action));
}

export default router;
