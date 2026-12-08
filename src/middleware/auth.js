export function requireLogin(req, res, next) {
  if (req.user) return next();
  if (req.method === 'GET') {
    req.flash('info', 'Please sign in to see that page.');
    return res.redirect(302, '/login');
  }
  // A POST (or HEAD) from a signed-out visitor: no flash, no session row.
  return res.redirect(303, '/login');
}

export function requireGuest(req, res, next) {
  if (!req.user) return next();
  return res.redirect(req.method === 'GET' ? 302 : 303, '/dashboard');
}

// The role comes from loadUser (read from the database on every request), never from sess.
// Signed out: the same redirect as requireLogin. Wrong role: 403, no query.
export function requireRole(...names) {
  return function roleGate(req, res, next) {
    if (!req.user) return requireLogin(req, res, next);
    if (names.includes(req.user.role)) return next();
    const err = new Error('Forbidden: wrong role');
    err.status = 403;
    err.publicMessage = "You don't have access to this page.";
    err.link = { href: '/account', text: 'Go to your account' };
    return next(err);
  };
}
