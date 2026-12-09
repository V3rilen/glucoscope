import { body, validationResult } from 'express-validator';

// T-022 day comments.
export const COPY = {
  body: 'Write between 1 and 1000 characters.',
  duplicate: 'You already left this comment on this day.',
};

// One string; no NUL (invalid in PostgreSQL text); CRLF → LF (browsers send CRLF, maxlength counts one); trimmed.
export const commentRules = [
  body('body')
    .default('')
    .isString()
    .bail()
    .custom((v) => !v.includes('\0'))
    .bail()
    .customSanitizer((v) => v.replace(/\r\n/g, '\n').trim())
    .isLength({ min: 1, max: 1000 }),
];

// Returns { ok, body }: the text after the CRLF → LF and trim clean-up (or as sent, when it was not a string or held a NUL),
// for saving or for the re-render.
export function readComment(req) {
  const ok = validationResult(req).isEmpty();
  const raw = typeof req.body?.body === 'string' ? req.body.body : '';
  return { ok, body: raw };
}
