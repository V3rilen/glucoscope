import { body, validationResult } from 'express-validator';

// T-022 invite form. Only the shape of the email is checked here; whether it is an account is never shown.
export const COPY = { email: 'Enter an email address like name@example.com.' };

export const inviteRules = [
  body('email').default('').isString().bail().custom((v) => !v.includes('\0')).trim().isLength({ min: 3, max: 254 }).bail().isEmail(),
];

// Returns { ok, email (trimmed, as entered) }.
export function readInvite(req) {
  const ok = validationResult(req).isEmpty();
  return { ok, email: typeof req.body?.email === 'string' ? req.body.email : '' };
}
