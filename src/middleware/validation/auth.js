import { body, validationResult } from 'express-validator';

export const COPY = {
  email: 'Enter a valid email address, like name@example.com.',
  displayName: 'Enter a name of 1 to 100 characters.',
  password: 'Use 8 to 72 characters. Accented letters and emoji count as more than one.',
  confirm: "Passwords don't match.",
  loginFailed: 'Email or password is incorrect. Check them and try again.',
};

export const PASSWORD_RULE = COPY.password;

// A NUL byte is invalid in PostgreSQL text and would otherwise be a 500.
const text = (field) => body(field).default('').isString().bail().custom((v) => !v.includes('\0')).trim();

export const registerRules = [
  text('email').isLength({ min: 3, max: 254 }).bail().isEmail(),
  text('displayName').isLength({ min: 1, max: 100 }),
  body('password')
    .default('')
    .isString()
    .bail()
    .custom((value) => {
      const bytes = Buffer.byteLength(value, 'utf8');
      return bytes >= 8 && bytes <= 72;
    }),
  body('confirmPassword')
    .default('')
    .custom((value, { req }) => value === req.body?.password),
];

export const loginRules = [
  text('email').notEmpty(),
  body('password').default('').isString().bail().notEmpty(),
];

const FIELD_COPY = { email: COPY.email, displayName: COPY.displayName, password: COPY.password, confirmPassword: COPY.confirm };

// Returns { errors: { field: message }, values: { email, displayName } }.
export function readResult(req) {
  const result = validationResult(req);
  const errors = {};
  for (const e of result.array({ onlyFirstError: true })) errors[e.path] = FIELD_COPY[e.path] ?? e.msg;
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  return { errors, ok: result.isEmpty(), values: { email: str(req.body?.email), displayName: str(req.body?.displayName) } };
}
