import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import pg from "pg";
import { parse } from "pg-connection-string";
import { assertTestDatabase } from "../../database/lib/guards.js";
import { MIGRATION_LOCK_KEY } from "../../database/lib/lock.js";

const repoRoot = path.resolve(import.meta.dirname, "../..");

// Opens a client to TEST_DATABASE_URL and runs all four test-database guards on it
// before returning. An unset or unsafe TEST_DATABASE_URL throws; it never skips.
export async function connectTestDatabase(env = process.env) {
  const client = new pg.Client({ connectionString: env.TEST_DATABASE_URL });
  await client.connect();
  try {
    await assertTestDatabase(client, env);
  } catch (err) {
    await client.end();
    throw err;
  }
  return client;
}

// Runs the guards, then drops and recreates public. The guards always run first.
export async function freshSchema(client, env = process.env) {
  await assertTestDatabase(client, env);
  await client.query("DROP SCHEMA public CASCADE");
  await client.query("CREATE SCHEMA public");
}

// Proves TEST_DATABASE_URL is safe before any CLI is spawned against it. Every
// spawn helper below calls this first, so a destructive command (db:reset --yes)
// can never reach a database the guards would refuse.
let guarded;
export async function guardedTestUrl() {
  guarded ??= (async () => {
    const client = await connectTestDatabase();
    await client.end();
    return process.env.TEST_DATABASE_URL;
  })();
  return guarded;
}

// A temporary database/ folder with migrations/, seed.sql and seed-test.sql.
export async function fixtureDir({ migrations = {}, seed = "", testSeed = "" } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "glucoscope-db-fixture-"));
  await fs.mkdir(path.join(root, "migrations"));
  for (const [name, sql] of Object.entries(migrations)) await fs.writeFile(path.join(root, "migrations", name), sql);
  await fs.writeFile(path.join(root, "seed.sql"), seed);
  await fs.writeFile(path.join(root, "seed-test.sql"), testSeed);
  return root;
}

// Spawns `node database/<script>.js` against the guarded test database. The child's
// env is an explicit allowlist; process.env is never spread into it.
// `env` entries set to undefined are removed (for example NODE_ENV). A test may
// override DATABASE_URL only for a negative case, and never with the app database.
// Resolves to { code, stdout, stderr, output }; `.childReady` resolves to the child
// process (or null if it never started), so a test can kill it in cleanup.
export function runCli(script, args = [], options = {}) {
  let childStarted;
  const childReady = new Promise((resolve) => { childStarted = resolve; });
  const done = startCli(script, args, options, childStarted);
  done.catch(() => childStarted(null));
  return Object.assign(done, { childReady });
}

async function startCli(script, args, { fixture, env = {} }, childStarted) {
  const url = await guardedTestUrl();
  if (env.DATABASE_URL !== undefined && parse(env.DATABASE_URL).database === "glucoscope") {
    throw new Error("runCli: a test may not point a CLI at the glucoscope app database");
  }
  const childEnv = { PATH: process.env.PATH, DATABASE_URL: url, NODE_ENV: "test" };
  if (fixture) childEnv.GLUCOSCOPE_DB_FIXTURE_DIR = fixture;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete childEnv[key];
    else childEnv[key] = value;
  }
  const child = spawn(process.execPath, [path.join(repoRoot, "database", `${script}.js`), ...args], { cwd: repoRoot, env: childEnv });
  childStarted(child);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr, output: stdout + stderr })));
}

// Waits until some backend is blocked waiting for the migration advisory lock.
// Races against `settled` so a run that never waits fails instead of hanging.
export async function waitForLockWaiter(observer, { pid, settled, timeoutMs = 10000 } = {}) {
  let done = false;
  settled?.then(() => { done = true; }, () => { done = true; });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (done) throw new Error("the run finished without waiting on the advisory lock");
    const result = await observer.query(
      "SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND objid = $2 AND ($1::int IS NULL OR pid = $1)",
      [pid ?? null, MIGRATION_LOCK_KEY],
    );
    if (result.rowCount) return result.rows[0].pid;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("no run waited on the advisory lock within the bound");
}

export async function tableExists(client, name) {
  return (await client.query("SELECT to_regclass($1) AS name", [`public.${name}`])).rows[0].name !== null;
}

export async function historyVersions(client) {
  if (!await tableExists(client, "schema_migrations")) return [];
  return (await client.query("SELECT version FROM public.schema_migrations ORDER BY version")).rows.map((row) => row.version);
}

export async function removeDir(dir) {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
}
