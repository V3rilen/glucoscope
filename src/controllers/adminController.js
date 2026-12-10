import { ROLE_NAMES, listUsers, getUser, setRole, setActive, deleteUser } from '../models/adminUserModel.js';
import { hasUploadSecret, revokeUploadSecret } from '../models/uploadSecretModel.js';
import { getTimezone } from '../models/userModel.js';
import { getSettings, updateSettings } from '../models/siteSettingsModel.js';
import { readSettings } from '../middleware/validation/siteSettings.js';
import { formatter, safeZone } from '../lib/time.js';

// R24–R30 (T-017): admin user management. Account metadata only, never health data (I8).
// The /admin role gate runs first (src/routes/admin.js); flashes are fixed copy (I10).

const PAGE_SIZE = 25;
const MAX_INT = 2147483647;
const LIST = '/admin/users';

function httpError(status, publicMessage, link) {
  const err = new Error(publicMessage);
  err.status = status;
  err.publicMessage = publicMessage;
  err.link = link;
  return err;
}
const noAccount = () => httpError(404, "That account doesn't exist.", { href: LIST, text: 'Back to all users' });

// :userId must be a positive int4; anything else is the 404 with no query.
export function requireUserId(req, res, next) {
  const raw = req.params.userId;
  if (typeof raw === 'string' && /^[1-9]\d{0,9}$/.test(raw) && Number(raw) <= MAX_INT) {
    req.target = { id: Number(raw) };
    return next();
  }
  return next(noAccount());
}

// Writes on your own account are refused, so the acting admin always stays an active admin.
export function refuseSelf(req, res, next) {
  if (req.target.id === req.user.id) {
    return next(httpError(403, "You can't change your own account here. Ask another admin.", { href: LIST, text: 'Back to all users' }));
  }
  return next();
}

const userHref = (id) => `${LIST}/${id}`;
const joinedIn = async (req) => {
  const zone = safeZone(await getTimezone(req.user.id));
  return (date) => formatter(zone, { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
};
const view = (u, joined) => ({
  id: u.id,
  name: u.display_name,
  email: u.email,
  role: u.role,
  status: u.is_active ? 'Active' : 'Disabled',
  active: u.is_active,
  joined: joined(u.created_at),
  href: userHref(u.id),
});

export async function listAccounts(req, res, next) {
  try {
    const rawPage = req.query.page;
    const page = typeof rawPage === 'string' && /^[1-9]\d{0,4}$/.test(rawPage) ? Number(rawPage) : 1;
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const q = rawQ && rawQ.length <= 100 ? rawQ : '';
    const rows = await listUsers({ q: q || null, limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE });
    const joined = await joinedIn(req);
    const pageHref = (p) => `${LIST}?${new URLSearchParams({ ...(q ? { q } : {}), page: String(p) })}`;
    return res.render('pages/admin-users', {
      title: 'Users',
      q,
      page,
      users: rows.slice(0, PAGE_SIZE).map((u) => view(u, joined)),
      firstHref: q ? `${LIST}?${new URLSearchParams({ q })}` : LIST,
      prevHref: page > 1 ? pageHref(page - 1) : null,
      nextHref: rows.length > PAGE_SIZE ? pageHref(page + 1) : null,
    });
  } catch (err) {
    return next(err);
  }
}

export async function showAccount(req, res, next) {
  try {
    const u = await getUser(req.target.id);
    if (!u) return next(noAccount());
    const [upload, joined] = await Promise.all([hasUploadSecret(u.id), joinedIn(req)]);
    return res.render('pages/admin-user', {
      title: u.display_name,
      account: view(u, joined),
      hasSecret: Boolean(upload?.has),
      self: u.id === req.user.id,
      roles: ROLE_NAMES,
    });
  } catch (err) {
    return next(err);
  }
}

// Each action sets a value, so a repeat is harmless; 0 rows means the account is gone (404).
function action(write, message) {
  return async function adminAction(req, res, next) {
    try {
      if ((await write(req)) === 0) return next(noAccount());
      req.flash('success', message);
      return res.redirect(303, userHref(req.target.id));
    } catch (err) {
      return next(err);
    }
  };
}

export async function changeRole(req, res, next) {
  const role = req.body?.role;
  if (typeof role !== 'string' || !ROLE_NAMES.includes(role)) {
    return next(httpError(400, 'Choose a role from the list.', { href: userHref(req.target.id), text: 'Back to the account' }));
  }
  return action((r) => setRole(r.target.id, role), 'Role updated.')(req, res, next);
}

export const disableAccount = action((req) => setActive(req.target.id, false), 'Account disabled.');
export const enableAccount = action((req) => setActive(req.target.id, true), 'Account enabled.');
export const revokeSecret = action((req) => revokeUploadSecret(req.target.id), 'Upload secret revoked.');

// Idempotent: a repeat (already gone) goes back to the list with no flash.
export async function deleteAccount(req, res, next) {
  try {
    if ((await deleteUser(req.target.id)) > 0) req.flash('success', 'Account deleted.');
    return res.redirect(303, LIST);
  } catch (err) {
    return next(err);
  }
}

// R56, R57 (T-027): the site defaults. A missing row is the plain error below, never a blank form (fails closed).
const SETTINGS = '/admin/settings';

const settingsPage = (res, status, { values, errors = {} }) =>
  res.status(status).render('pages/admin-settings', {
    title: Object.keys(errors).length ? 'Error: Site settings' : 'Site settings',
    values,
    errors,
  });

export async function showSettings(req, res, next) {
  try {
    let s;
    try {
      s = await getSettings();
    } catch (err) {
      err.status = 500;
      err.publicMessage = 'Site settings are missing. Run the database seed, then reload.';
      throw err;
    }
    return settingsPage(res, 200, {
      values: {
        default_units: s.default_units,
        default_target_low: String(s.default_target_low),
        default_target_high: String(s.default_target_high),
        urgent_low: String(s.urgent_low),
        urgent_high: String(s.urgent_high),
        registration_open: s.registration_open === true,
      },
    });
  } catch (err) {
    return next(err);
  }
}

// Sets absolute values on the one row, so a repeat is harmless (last write wins).
export async function saveSettings(req, res, next) {
  try {
    const { ok, errors, values, settings } = readSettings(req.body);
    if (!ok) return settingsPage(res, 422, { values, errors });
    await updateSettings(settings);
    req.flash('success', 'Site settings saved.');
    return res.redirect(303, SETTINGS);
  } catch (err) {
    return next(err);
  }
}
