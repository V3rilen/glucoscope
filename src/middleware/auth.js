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
