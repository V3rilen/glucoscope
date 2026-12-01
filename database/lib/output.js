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

export function printCliError(err) {
  console.error(err instanceof CliError ? err.message : "Database command failed.");
  if (!(err instanceof CliError)) console.error("Next: inspect the database error locally, then rerun the command.");
  process.exitCode = 1;
}

export function sqlState(err) {
  return err?.code ?? "unknown";
}

export function logDatabaseError(err, label) {
  console.error(`Database error (${label})`, sqlState(err));
}
