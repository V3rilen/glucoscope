import { Router } from 'express';
import { requireTicketId, showMyTickets, newTicket, createTicket, showTicket, reply } from '../controllers/ticketsController.js';
import { requireLogin } from '../middleware/auth.js';
import { ticketRules, messageRules } from '../middleware/validation/tickets.js';

// R58–R62 (T-028): a user's own support tickets. The admin side (R63–R67) is in src/routes/admin.js.
// /support/new is registered before /support/:ticketId.
const router = Router();
const own = [requireLogin, requireTicketId];

router.get('/support', requireLogin, showMyTickets);
router.get('/support/new', requireLogin, newTicket);
router.post('/support', requireLogin, ticketRules, createTicket);
router.get('/support/:ticketId', ...own, showTicket({ admin: false }));
router.post('/support/:ticketId/messages', ...own, messageRules, reply({ admin: false }));

export default router;
