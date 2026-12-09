import { Router } from 'express';
import { requireLinkId, showSharing, sendInvite, changeLink, showLink } from '../controllers/sharingController.js';
import { requireLogin } from '../middleware/auth.js';
import { inviteRules } from '../middleware/validation/sharing.js';

// R31–R37 (T-022): the Sharing page, invites, status changes and history. Every route is signed-in only;
// who may do what is decided in SQL by the actor rule (src/models/careLinkModel.js).
const router = Router();
const link = [requireLogin, requireLinkId];

router.get('/sharing', requireLogin, showSharing);
router.post('/sharing/invites', requireLogin, inviteRules, sendInvite);
router.get('/sharing/links/:linkId', ...link, showLink);
for (const action of ['accept', 'decline', 'cancel', 'revoke']) {
  router.post(`/sharing/links/:linkId/${action}`, ...link, changeLink(action));
}

export default router;
