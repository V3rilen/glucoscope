import { hasUploadSecret, replaceUploadSecret } from '../models/uploadSecretModel.js';
import { getTimezone, updateTimezone } from '../models/userModel.js';
import { ZONES, isZone, safeZone } from '../lib/time.js';

const TIMEZONE_ERROR = 'Choose a time zone from the list.';

// Shared by GET /account and the 422 re-render, so the upload form always carries its version.
async function renderAccount(req, res, status, extra = {}) {
  const [upload, timezone] = await Promise.all([hasUploadSecret(req.user.id), getTimezone(req.user.id)]);
  res.status(status).render('pages/account', {
    title: extra.timezoneError ? 'Error: Account' : 'Account',
    account: req.user,
    upload,
    zones: ZONES,
    zone: safeZone(timezone),
    ...extra,
  });
}

export async function showAccount(req, res, next) {
  try {
    await renderAccount(req, res, 200);
  } catch (err) {
    next(err);
  }
}

// Sets a value, so repeating it is harmless (idempotent).
export async function saveTimezone(req, res, next) {
  try {
    const timezone = req.body?.timezone;
    if (!isZone(timezone)) return await renderAccount(req, res, 422, { timezoneError: TIMEZONE_ERROR });
    // 0 rows: the account was deactivated mid-request. No "saved" message.
    if ((await updateTimezone(req.user.id, timezone)) === 0) return res.redirect(303, '/login');
    req.flash('success', 'Your time zone has been saved.');
    return res.redirect(303, '/account');
  } catch (err) {
    return next(err);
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
