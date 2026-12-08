import { findSessionUser } from '../models/userModel.js';
import { regenerate } from './session.js';

// Skipped when signed out (no query).
export async function loadUser(req, res, next) {
  try {
    res.locals.currentUser = null;
    const id = req.session?.userId;
    if (!id) return next();
    const user = await findSessionUser(id);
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
