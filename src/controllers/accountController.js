import { hasUploadSecret, replaceUploadSecret } from '../models/uploadSecretModel.js';

export async function showAccount(req, res, next) {
  try {
    const upload = await hasUploadSecret(req.user.id);
    res.render('pages/account', { title: 'Account', account: req.user, upload });
  } catch (err) {
    next(err);
  }
}

// req.get('host'), never req.hostname (which honours X-Forwarded-Host). Anything odd shows a placeholder.
function uploadUrl(req, secret) {
  const host = req.get('host') ?? '';
  const safe = /^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(host) ? host : 'YOUR-SITE';
  return `https://${secret}@${safe}/api/v1/`;
}

// The secret is shown once, in this reply: never in the session, a flash or a redirect (I10).
export async function createUploadSecret(req, res, next) {
  try {
    // Kept as a string end to end; a missing or odd value is treated as stale with no query.
    const version = typeof req.body?.version === 'string' ? req.body.version : '';
    const secret = /^\d{1,18}$/.test(version) ? await replaceUploadSecret(req.user.id, version) : null;
    if (!secret) {
      return res.status(409).render('pages/upload-secret-used', { title: 'Upload secret already created' });
    }
    return res.render('pages/upload-secret', {
      title: 'Your xDrip+ upload address',
      account: req.user,
      url: uploadUrl(req, secret),
    });
  } catch (err) {
    return next(err);
  }
}
