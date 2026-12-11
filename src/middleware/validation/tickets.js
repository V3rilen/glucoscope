import { body, validationResult } from 'express-validator';
import { CATEGORIES } from '../../models/ticketModel.js';

// T-028 support tickets. Fixed copy (I10).
export const COPY = {
  category: 'Choose what this ticket is about.',
  subject: 'Write a subject of up to 150 characters.',
  body: 'Write between 1 and 5000 characters.',
};

// Exactly one string (a repeated field arrives as an array), no NUL (invalid in PostgreSQL text).
const text = (field) =>
  body(field)
    .default('')
    .custom((v) => typeof v === 'string' && !v.includes('\0'))
    .bail();

// Browsers send CRLF; maxlength counts one character per line break.
const bodyRule = text('body')
  .customSanitizer((v) => v.replace(/\r\n/g, '\n').trim())
  .isLength({ min: 1, max: 5000 })
  .withMessage(COPY.body);

export const ticketRules = [
  body('category').custom((v) => CATEGORIES.includes(v)).withMessage(COPY.category),
  text('subject').trim().isLength({ min: 1, max: 150 }).withMessage(COPY.subject),
  bodyRule,
];

export const messageRules = [bodyRule];

// Returns { ok, errors: { field: message }, values }. Values are as cleaned up (or '' when not one string).
export function readTicket(req) {
  const result = validationResult(req);
  const errors = {};
  for (const e of result.array({ onlyFirstError: true })) {
    errors[e.path] = e.msg === 'Invalid value' ? COPY[e.path] : e.msg;
  }
  const str = (v) => (typeof v === 'string' && !v.includes('\0') ? v : '');
  return {
    ok: result.isEmpty(),
    errors,
    values: {
      category: CATEGORIES.includes(req.body?.category) ? req.body.category : '',
      subject: str(req.body?.subject),
      body: str(req.body?.body),
    },
  };
}
