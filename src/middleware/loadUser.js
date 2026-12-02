import { query } from '../models/db.js';
import { regenerate } from './session.js';

// Never selects password_hash. Skipped when signed out (no query).
export async function loadUser(req, res, next) {
  try {
    res.locals.currentUser = null;
    const id = req.session?.userId;
    if (!id) return next();
    const { rows } = await query(
      'SELECT u.id, u.display_name, u.email, r.name AS role, u.is_active FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1',
      [id],
    );
    const user = rows[0];
    if (!user || !user.is_active) {
      // regenerate, not destroy: req.session must stay usable for flash.
      await regenerate(req);
      return next();
    }
    req.user = { id: user.id, displayName: user.display_name, email: user.email, role: user.role };
    res.locals.currentUser = { id: user.id, displayName: user.display_name, role: user.role };
    return next();
  } catch (err) {
    return next(err);
  }
}
