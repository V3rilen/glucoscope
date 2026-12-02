import { parse } from "pg-connection-string";
import { refuse } from "./output.js";

export const SAFE_DATABASES = new Set(["glucoscope", "glucoscope_test"]);

export function assertSeedEnvironment(env = process.env, operation = "seed") {
  if (!['development', 'test'].includes(env.NODE_ENV)) {
    const next = operation === "reset" ? "set NODE_ENV=development or NODE_ENV=test, then rerun npm run db:reset -- --yes." : "set NODE_ENV=development or NODE_ENV=test, then rerun npm run db:seed -- --test.";
    refuse(`Refusing ${operation}: NODE_ENV must be development or test (got ${env.NODE_ENV || 'unset'}).`, next);
  }
}

export async function assertDatabaseAllowlist(client, env = process.env) {
  let parsed;
  try { parsed = parse(env.DATABASE_URL || ""); } catch {
    refuse("Refusing database command: DATABASE_URL is not a valid connection string.", "fix DATABASE_URL in .env (copy the format from .env.example), then rerun the command.");
  }
  const name = parsed.database || "unset";
  if (!SAFE_DATABASES.has(name)) refuse(`Refusing database command: database name is not on the allowlist (${name}).`, "point DATABASE_URL in .env at the glucoscope or glucoscope_test database, then rerun.");
  const result = await client.query("SELECT current_database() AS name");
  if (!SAFE_DATABASES.has(result.rows[0]?.name) || result.rows[0].name !== name) {
    refuse(`Refusing database command: the connected database is not the allowlisted database (${name}).`, "point DATABASE_URL in .env at the glucoscope or glucoscope_test database it names, then rerun.");
  }
}

export async function assertTestDatabase(client, env = process.env) {
  if (!env.TEST_DATABASE_URL) refuse("Refusing database tests: TEST_DATABASE_URL is unset.", "copy TEST_DATABASE_URL from .env.example and point it at glucoscope_test.");
  let parsed;
  try { parsed = parse(env.TEST_DATABASE_URL); } catch { parsed = {}; }
  const name = parsed.database || "unset";
  if (name !== "glucoscope_test") refuse(`Refusing database tests: parsed database name is ${name}.`, "set TEST_DATABASE_URL to the glucoscope_test database.");
  if (env.TEST_DATABASE_URL === env.DATABASE_URL) refuse("Refusing database tests: TEST_DATABASE_URL equals DATABASE_URL.", "use a separate glucoscope_test connection string.");
  if (env.NODE_ENV === "production") refuse("Refusing database tests: NODE_ENV is production.", "set NODE_ENV=test before running npm run test:db.");
  const result = await client.query("SELECT current_database() AS name");
  if (result.rows[0]?.name !== "glucoscope_test") refuse(`Refusing database tests: connected database is ${result.rows[0]?.name || "unknown"}.`, "set TEST_DATABASE_URL to the glucoscope_test database.");
}
