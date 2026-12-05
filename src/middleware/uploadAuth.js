import { findUserByUploadSecret } from '../models/uploadSecretModel.js';

// xDrip+ sends api-secret: the 40-char hex SHA-1 of the secret in its Base URL.
// Header only: the API never reads the session cookie (I11, I12).
export async function requireUploadSecret(req, res, next) {
  try {
    const header = (req.get('api-secret') ?? '').trim().toLowerCase();
    // A malformed header never reaches the database.
    const user = /^[0-9a-f]{40}$/.test(header) ? await findUserByUploadSecret(header) : null;
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    req.uploader = { id: user.id };
    return next();
  } catch (err) {
    return next(err);
  }
}
