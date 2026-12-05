import express, { Router } from 'express';
import { requireUploadSecret } from '../middleware/uploadAuth.js';
import { postEntries, apiNotFound, apiErrorHandler } from '../controllers/apiController.js';

// Mounted at /api/v1 above the form parser and the session (contracts.md § 2):
// the secret is checked before any body is read, and no cookie is read or set.
const router = Router();

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

// express.json runs per route, after the secret check (ADR 0004). The limit applies after inflation.
router.post('/entries', requireUploadSecret, express.json({ limit: '1mb' }), postEntries);

router.use(apiNotFound);
router.use(apiErrorHandler);

export default router;
