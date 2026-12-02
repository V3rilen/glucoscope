const TYPES = new Set(['success', 'info', 'error']);

// req.flash(type, message): fixed copy only, never request data (I9).
// Shown once, on the next page that renders.
export function flash(req, res, next) {
  req.flash = (type, message) => {
    if (!TYPES.has(type)) throw new TypeError(`Unknown flash type: ${type}`);
    (req.session.flash ??= []).push({ type, message });
  };
  res.locals.flash = [];

  const render = res.render.bind(res);
  res.render = (view, options, callback) => {
    const queue = req.session?.flash;
    if (req.method !== 'HEAD' && queue?.length && res.statusCode < 400) {
      res.locals.flash = queue;
      delete req.session.flash;
    }
    return render(view, options, callback);
  };
  next();
}
