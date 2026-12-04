// Startup configuration read from the environment (contracts.md § 7.1).
export const SESSION_SECRET_PLACEHOLDER = 'change-me-to-a-long-random-string-of-at-least-32-characters';
const MIN_SECRET_LENGTH = 32;

// Never echo the value: it is a secret, and a too-short one is still a secret.
export function readSessionSecret(env = process.env) {
  const secret = env.SESSION_SECRET;
  const next = "Next: set SESSION_SECRET in .env (generate one with: node -e \"console.log(require('node:crypto').randomBytes(32).toString('hex'))\")";
  if (!secret) throw new Error(`SESSION_SECRET is not set. ${next}`);
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters. ${next}`);
  }
  if (secret === SESSION_SECRET_PLACEHOLDER) {
    throw new Error(`SESSION_SECRET is still the placeholder from .env.example. ${next}`);
  }
  return secret;
}
