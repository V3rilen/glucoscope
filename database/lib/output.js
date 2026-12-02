export class CliError extends Error {
  constructor(kind, reason, next) {
    if (!next || !next.trim()) throw new TypeError("A Next step is required");
    super(`${reason}\nNext: ${next.replace(/^Next:\s*/, "")}`);
    this.kind = kind;
  }
}

export function refuse(reason, next) {
  throw new CliError("refusal", reason, next);
}

export function fail(reason, next) {
  throw new CliError("failure", reason, next);
}

export function sqlState(err) {
  return err?.code ?? "unknown";
}

// I9: an unexpected error prints only its code (SQLSTATE or Node error code), never
// its message, detail, the error object, a URL or a password.
export function printCliError(err) {
  if (err instanceof CliError) {
    console.error(err.message);
  } else {
    console.error(`Database command failed (${sqlState(err)}).`);
    console.error("Next: check that the database is running (npm run db:up) and that DATABASE_URL in .env is correct, then rerun the command.");
  }
  process.exitCode = 1;
}

export function logDatabaseError(err, label) {
  console.error(`Database error (${label})`, sqlState(err));
}
