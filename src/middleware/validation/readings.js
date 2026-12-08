import { body, validationResult } from 'express-validator';

export const COPY = {
  mgdl: 'Enter a whole number from 20 to 600.',
  readingTime: "Enter the date and time of the reading. It can't be in the future.",
  notes: 'Keep notes to 500 characters or fewer.',
  duplicate: 'You already have a fingerstick with this time and value.',
};

// Shape checks only. The time is converted and bounded in the controller, which needs the patient's zone.
// Every value must be one string (a repeated key arrives as an array and fails isString).
export const readingRules = [
  body('mgdl')
    .default('')
    .isString()
    .bail()
    .trim()
    .matches(/^\d{2,3}$/)
    .bail()
    .isInt({ min: 20, max: 600 }),
  body('readingTime')
    .default('')
    .isString()
    .bail()
    .trim()
    .matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/),
  body('notes')
    .default('')
    .isString()
    .bail()
    // A NUL byte is invalid in PostgreSQL text. Browsers send CRLF but maxlength counts one per line break.
    .custom((v) => !v.includes('\0'))
    .bail()
    .customSanitizer((v) => v.replace(/\r\n/g, '\n').trim())
    .isLength({ max: 500 }),
];

const str = (v) => (typeof v === 'string' ? v : '');

// Returns { ok, errors: { field: message }, values: { mgdl, readingTime, notes } } (values as entered, for the re-render).
export function readReading(req) {
  const result = validationResult(req);
  const errors = {};
  for (const e of result.array({ onlyFirstError: true })) errors[e.path] = COPY[e.path] ?? COPY.mgdl;
  const values = { mgdl: str(req.body?.mgdl), readingTime: str(req.body?.readingTime), notes: str(req.body?.notes) };
  return { ok: result.isEmpty(), errors, values };
}
