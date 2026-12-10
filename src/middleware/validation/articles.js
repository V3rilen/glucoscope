import { body, validationResult } from 'express-validator';

// T-023 article form (create and edit). Fixed copy (I10).
export const COPY = {
  title: 'Enter a title of 1 to 150 characters.',
  slugEmpty: 'Add a web address using letters and numbers.',
  slugFormat: 'Use lowercase letters, numbers and single dashes, up to 80 characters.',
  slugReserved: 'This address is reserved. Choose a different one.',
  slugTaken: 'Another article already uses this address. Choose a different one, or leave it blank to make one from the title.',
  slugTakenDerived: 'An article with this title already has that address. Enter a different web address.',
  status: 'Choose Draft or Published.',
  body: 'Write between 1 and 20,000 characters.',
};

// Paths under /articles that an article can't take (src/routes/articles.js; T-024 adds /articles/recommended).
export const RESERVED_SLUGS = Object.freeze(['create', 'saved', 'recommended']);
export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const STATUSES = Object.freeze(['draft', 'published']);

// "Connect xDrip+ to Glucoscope" → "connect-xdrip-to-glucoscope". Cut to 80, then trim dashes, so it never ends in one.
export function slugFromTitle(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 80)
    .replace(/^-+|-+$/g, '');
}

// Exactly one string (a repeated field arrives as an array), no NUL (invalid in PostgreSQL text).
const text = (field) =>
  body(field)
    .default('')
    .custom((v) => typeof v === 'string' && !v.includes('\0'))
    .bail();

export const articleRules = [
  text('title').trim().isLength({ min: 1, max: 150 }).withMessage(COPY.title),
  text('slug')
    .trim()
    .toLowerCase()
    .customSanitizer((v, { req }) => {
      req.slugDerived = v === '';
      return v === '' && typeof req.body?.title === 'string' ? slugFromTitle(req.body.title) : v;
    })
    .custom((v) => v !== '')
    .withMessage(COPY.slugEmpty)
    .bail()
    .custom((v) => v.length <= 80 && SLUG_PATTERN.test(v))
    .withMessage(COPY.slugFormat)
    .bail()
    .custom((v) => !RESERVED_SLUGS.includes(v))
    .withMessage(COPY.slugReserved),
  body('status').custom((v) => STATUSES.includes(v)).withMessage(COPY.status),
  // Browsers send CRLF; maxlength counts one character per line break.
  text('body')
    .customSanitizer((v) => v.replace(/\r\n/g, '\n').trim())
    .isLength({ min: 1, max: 20000 })
    .withMessage(COPY.body),
];

// The message for a field that failed its type check (not one string), before any withMessage applies.
const FALLBACK = { title: COPY.title, slug: COPY.slugFormat, status: COPY.status, body: COPY.body };

// Returns { ok, errors: { field: message }, values, slugDerived }. Values are as cleaned up (or '' when not a string).
// A slug made from the title is not echoed back into the field: the field stays as the admin left it (blank).
export function readArticle(req) {
  const result = validationResult(req);
  const errors = {};
  for (const e of result.array({ onlyFirstError: true })) {
    errors[e.path] = e.msg === 'Invalid value' ? FALLBACK[e.path] : e.msg;
  }
  const str = (v) => (typeof v === 'string' && !v.includes('\0') ? v : '');
  const status = STATUSES.includes(req.body?.status) ? req.body.status : 'draft';
  const slugDerived = req.slugDerived === true;
  return {
    ok: result.isEmpty(),
    errors,
    slugDerived,
    slug: str(req.body?.slug),
    values: { title: str(req.body?.title), slug: slugDerived ? '' : str(req.body?.slug), status, body: str(req.body?.body) },
  };
}
