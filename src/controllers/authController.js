import { COPY, PASSWORD_RULE, readResult } from '../middleware/validation/auth.js';
import { regenerate, save } from '../middleware/session.js';
import { createUser, verifyLogin, DuplicateEmailError } from '../models/userModel.js';
import { isRegistrationOpen } from '../models/siteSettingsModel.js';

const CLOSED = {
  message: 'Registration is closed. Already have an account?',
  link: { href: '/login', text: 'Sign in' },
};

async function startSession(req, userId) {
  await regenerate(req);
  req.session.userId = userId;
}

const registerPage = (res, status, extra = {}) =>
  res.status(status).render('pages/register', {
    title: (extra.errors && Object.keys(extra.errors).length) || extra.duplicateEmail ? 'Error: Create account' : 'Create account',
    passwordRule: PASSWORD_RULE,
    values: {},
    errors: {},
    ...extra,
  });

export async function showRegister(req, res, next) {
  try {
    if (!(await isRegistrationOpen())) return registerPage(res, 200, { closed: CLOSED });
    return registerPage(res, 200);
  } catch (err) {
    return next(err);
  }
}

export async function register(req, res, next) {
  try {
    if (!(await isRegistrationOpen())) {
      return registerPage(res, 403, { closed: CLOSED });
    }
    const { errors, ok, values } = readResult(req);
    if (!ok) return registerPage(res, 422, { errors, values });
    let userId;
    try {
      userId = await createUser({ email: values.email, password: req.body?.password, displayName: values.displayName });
    } catch (err) {
      if (err instanceof DuplicateEmailError) {
        return registerPage(res, 422, { errors: {}, values, duplicateEmail: true });
      }
      throw err;
    }
    await startSession(req, userId);
    req.flash('success', 'Your account has been created.');
    await save(req);
    return res.redirect(303, '/dashboard');
  } catch (err) {
    return next(err);
  }
}

const loginPage = (res, status, values = {}, failed = false) =>
  res.status(status).render('pages/login', {
    title: failed ? 'Error: Sign in' : 'Sign in',
    values,
    failed,
    loginFailed: COPY.loginFailed,
  });

export function showLogin(req, res) {
  loginPage(res, 200);
}

export async function login(req, res, next) {
  try {
    const { ok, values } = readResult(req);
    const user = ok && (await verifyLogin(values.email, req.body?.password));
    if (!user) return loginPage(res, 401, { email: values.email }, true);
    await startSession(req, user.id);
    await save(req);
    return res.redirect(303, '/dashboard');
  } catch (err) {
    return next(err);
  }
}

export async function logout(req, res, next) {
  try {
    await regenerate(req);
    req.flash('success', 'You have signed out.');
    await save(req);
    return res.redirect(303, '/login');
  } catch (err) {
    return next(err);
  }
}
