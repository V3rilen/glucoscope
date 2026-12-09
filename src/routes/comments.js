import { Router } from 'express';
import {
  requireDay,
  requireCommentId,
  showDay,
  createComment,
  editComment,
  saveComment,
  removeComment,
} from '../controllers/commentsController.js';
import { requireLogin } from '../middleware/auth.js';
import { requirePatientAccess } from '../middleware/patientAccess.js';
import { commentRules } from '../middleware/validation/comments.js';

// R38–R42 (T-022): day comments. Every route runs requirePatientAccess first (I8: the patient or an
// accepted caregiver); edit and delete rules are in the SQL (src/models/dayCommentModel.js).
const router = Router();
const day = [requireLogin, requirePatientAccess, requireDay];
const comment = [requireLogin, requirePatientAccess, requireCommentId];

router.get('/patients/:id/days/:date', ...day, showDay);
router.post('/patients/:id/days/:date/comments', ...day, commentRules, createComment);
router.get('/patients/:id/comments/:commentId/edit', ...comment, editComment);
router.post('/patients/:id/comments/:commentId', ...comment, commentRules, saveComment);
router.post('/patients/:id/comments/:commentId/delete', ...comment, removeComment);

export default router;
