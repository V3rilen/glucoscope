// Spawned db:migrate, db:seed and db:reset. Every spawn goes through runCli, which
// runs the four test-database guards before any child process starts, and every
// fixture lives in a temporary folder (never database/migrations/).
import { test, before, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { connectTestDatabase, fixtureDir, freshSchema, historyVersions, removeDir, runCli, tableExists, waitForLockWaiter } from "./helpers/testDb.js";
import { MIGRATION_LOCK_KEY } from "../database/lib/lock.js";

const SENTINEL = "leak-sentinel@example.com";
let client;
let fixture;

before(async () => { client = await connectTestDatabase(); });
beforeEach(async () => { await freshSchema(client); });
afterEach(async () => { await removeDir(fixture); fixture = undefined; });
after(async () => { await client?.end(); });

async function keepProbe() {
  await client.query("CREATE TABLE keep_probe (v text); INSERT INTO keep_probe VALUES ('kept')");
}
async function keepProbeSurvived() {
  if (!await tableExists(client, "keep_probe")) return false;
  return (await client.query("SELECT v FROM keep_probe")).rows.map((row) => row.v).join() === "kept";
}
function otherDatabaseUrl(name) {
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.pathname = `/${name}`;
  return url.toString();
}

// --- db:reset ---------------------------------------------------------------------

test("reset refuses without --yes, names the next step and deletes nothing", async () => {
  await keepProbe();
  fixture = await fixtureDir();
  const result = await runCli("reset", [], { fixture });
  assert.equal(result.code, 1);
  assert.match(result.output, /Refusing reset without --yes/);
  assert.match(result.output, /Next: rerun as npm run db:reset -- --yes/);
  assert.ok(await keepProbeSurvived());
});

for (const [label, nodeEnv] of [["production", "production"], ["unset", undefined], ["staging", "staging"]]) {
  test(`reset and seed --test refuse NODE_ENV ${label} and write nothing`, async () => {
    await keepProbe();
    for (const [script, args] of [["reset", ["--yes"]], ["seed", ["--test"]]]) {
      const result = await runCli(script, args, { env: { NODE_ENV: nodeEnv } });
      assert.equal(result.code, 1, `${script}: ${result.output}`);
      assert.match(result.output, /NODE_ENV must be development or test/);
      assert.match(result.output, /Next:/);
    }
    assert.ok(await keepProbeSurvived());
  });
}

test("reset and seed --test refuse a database that is not on the allowlist", async () => {
  for (const [script, args] of [["reset", ["--yes"]], ["seed", ["--test"]]]) {
    const result = await runCli(script, args, { env: { DATABASE_URL: otherDatabaseUrl("postgres") } });
    assert.equal(result.code, 1, `${script}: ${result.output}`);
    assert.match(result.output, /not on the allowlist \(postgres\)/);
    assert.match(result.output, /Next: point DATABASE_URL in \.env/);
  }
});

test("reset --yes replaces the schema, applies migrations and both seed files", async () => {
  await keepProbe();
  fixture = await fixtureDir({
    migrations: { "0001_probe.sql": "CREATE TABLE probe (name text PRIMARY KEY);" },
    seed: "INSERT INTO probe VALUES ('default');",
    testSeed: "INSERT INTO probe VALUES ('fixture');",
  });
  const result = await runCli("reset", ["--yes"], { fixture });
  assert.equal(result.code, 0, result.output);
  assert.equal(await tableExists(client, "keep_probe"), false);
  assert.deepEqual(await historyVersions(client), [1]);
  assert.deepEqual((await client.query("SELECT name FROM probe ORDER BY name")).rows.map((r) => r.name), ["default", "fixture"]);
});

test("a failed reset rolls back completely: existing data survives and the error is code-only", async () => {
  await keepProbe();
  fixture = await fixtureDir({
    migrations: {
      "0001_ok.sql": "CREATE TABLE reset_ok (id integer);",
      "0002_fail.sql": `CREATE TABLE reset_probe (id integer); SELECT '${SENTINEL}'::int;`,
    },
  });
  const result = await runCli("reset", ["--yes"], { fixture });
  assert.equal(result.code, 1);
  assert.match(result.output, /22P02/);
  assert.match(result.output, /Next: fix the file, then rerun npm run db:reset -- --yes\./);
  assert.doesNotMatch(result.output, /leak-sentinel/);
  assert.ok(await keepProbeSurvived(), "the pre-reset data was not restored");
  assert.equal(await tableExists(client, "reset_ok"), false);
  assert.equal(await tableExists(client, "reset_probe"), false);
});

test("a reset broken by a file's own COMMIT says the database may be part-built", async () => {
  await keepProbe();
  fixture = await fixtureDir({ migrations: { "0001_commit.sql": "CREATE TABLE half_probe (id integer); COMMIT; BEGIN; SELECT 'x'::int;" } });
  const result = await runCli("reset", ["--yes"], { fixture });
  assert.equal(result.code, 1);
  assert.match(result.output, /ran its own COMMIT[\s\S]*may be part-built\.\nNext: remove the transaction statements from that file, then rerun npm run db:reset -- --yes\./);
  assert.equal(await tableExists(client, "keep_probe"), false, "the drop was committed by the file's COMMIT");
});

test("reset with a no-transaction migration commits the drop first, then applies and records it", async () => {
  fixture = await fixtureDir({
    migrations: {
      "0001_table.sql": "CREATE TABLE reset_index_probe (id integer);",
      "0002_index.sql": "-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY reset_index ON reset_index_probe (id);",
    },
  });
  const result = await runCli("reset", ["--yes"], { fixture });
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(await historyVersions(client), [1, 2]);
  const index = await client.query("SELECT i.indisvalid FROM pg_index i WHERE i.indexrelid = 'public.reset_index'::regclass");
  assert.equal(index.rows[0].indisvalid, true);
});

test("reset --yes applies a destructive migration without a separate flag", async () => {
  fixture = await fixtureDir({ migrations: { "0001_drop.sql": "-- migrate:destructive\nCREATE TABLE destructive_probe (id integer);" } });
  const result = await runCli("reset", ["--yes"], { fixture });
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(await historyVersions(client), [1]);
});

// --- db:migrate -------------------------------------------------------------------

test("migrate with a missing migrations folder applies nothing and exits 0", async () => {
  fixture = await fixtureDir();
  await fs.rm(path.join(fixture, "migrations"), { recursive: true });
  const result = await runCli("migrate", [], { fixture });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /No pending migrations/);
  assert.deepEqual(await historyVersions(client), []);
});

test("migrate with an empty migrations folder applies nothing and exits 0", async () => {
  fixture = await fixtureDir();
  const result = await runCli("migrate", [], { fixture });
  assert.equal(result.code, 0, result.output);
  assert.deepEqual(await historyVersions(client), []);
});

test("a failing file leaves no table and no schema_migrations row, and stderr has the code but no value", async () => {
  fixture = await fixtureDir({ migrations: { "0001_fail.sql": `CREATE TABLE probe (id integer); SELECT '${SENTINEL}'::int;` } });
  const result = await runCli("migrate", [], { fixture });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /22P02/);
  assert.match(result.stderr, /Next: fix the file/);
  assert.doesNotMatch(result.output, /leak-sentinel/);
  assert.equal(await tableExists(client, "probe"), false);
  assert.deepEqual(await historyVersions(client), []);
});

test("migrate refuses when an applied file's checksum changed", async () => {
  fixture = await fixtureDir({ migrations: { "0001_probe.sql": "CREATE TABLE probe (id integer);" } });
  assert.equal((await runCli("migrate", [], { fixture })).code, 0);
  await fs.writeFile(path.join(fixture, "migrations", "0001_probe.sql"), "CREATE TABLE probe (id bigint);");
  const result = await runCli("migrate", [], { fixture });
  assert.equal(result.code, 1);
  assert.match(result.output, /checksum mismatch for 0001_probe\.sql/);
  assert.match(result.output, /Next: restore the applied file exactly/);
});

test("migrate refuses a destructive file without --confirm-destructive and applies it with the flag", async () => {
  fixture = await fixtureDir({ migrations: { "0001_drop.sql": "-- migrate:destructive\nCREATE TABLE destructive_probe (id integer);" } });
  const refused = await runCli("migrate", [], { fixture });
  assert.equal(refused.code, 1);
  assert.match(refused.output, /Refusing destructive migration 0001_drop\.sql/);
  assert.match(refused.output, /Next: review the migration, then rerun npm run db:migrate -- --confirm-destructive/);
  assert.equal(await tableExists(client, "destructive_probe"), false);
  assert.deepEqual(await historyVersions(client), []);
  const applied = await runCli("migrate", ["--confirm-destructive"], { fixture });
  assert.equal(applied.code, 0, applied.output);
  assert.equal(await tableExists(client, "destructive_probe"), true);
  assert.deepEqual(await historyVersions(client), [1]);
});

test("migrate refuses everything when any pending file is invalid: nothing is applied", async () => {
  fixture = await fixtureDir({ migrations: { "0001_valid.sql": "CREATE TABLE valid_probe (id integer);", "0002_bad.sql": "-- migrate:unknown\nSELECT 1;" } });
  const result = await runCli("migrate", [], { fixture });
  assert.equal(result.code, 1);
  assert.match(result.output, /unknown or malformed migration marker/);
  assert.equal(await tableExists(client, "valid_probe"), false);
  assert.deepEqual(await historyVersions(client), []);
});

test("an unexpected database error prints its SQLSTATE and a next step, never the URL or password", async () => {
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.password = "wrong-password-sentinel";
  fixture = await fixtureDir();
  const result = await runCli("migrate", [], { fixture, env: { DATABASE_URL: url.toString() } });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Database command failed \(28P01\)\./);
  assert.match(result.stderr, /Next: check that the database is running/);
  assert.doesNotMatch(result.output, /wrong-password-sentinel|postgres:\/\//);
});

// --- db:seed ----------------------------------------------------------------------

const seedFixture = () => fixtureDir({
  migrations: { "0001_probe.sql": "CREATE TABLE seed_probe (name text PRIMARY KEY);" },
  seed: "INSERT INTO seed_probe VALUES ('default') ON CONFLICT DO NOTHING;",
  testSeed: "INSERT INTO seed_probe VALUES ('test-only') ON CONFLICT DO NOTHING;",
});
const seedRows = async () => (await client.query("SELECT name FROM seed_probe ORDER BY name")).rows.map((r) => r.name);

test("db:seed without --test never reads seed-test.sql; with --test it loads both", async () => {
  fixture = await seedFixture();
  assert.equal((await runCli("migrate", [], { fixture })).code, 0);
  const plain = await runCli("seed", [], { fixture });
  assert.equal(plain.code, 0, plain.output);
  assert.deepEqual(await seedRows(), ["default"]);
  const withTest = await runCli("seed", ["--test"], { fixture });
  assert.equal(withTest.code, 0, withTest.output);
  assert.deepEqual(await seedRows(), ["default", "test-only"]);
});

test("db:seed --test with NODE_ENV=staging is refused and writes nothing", async () => {
  fixture = await seedFixture();
  assert.equal((await runCli("migrate", [], { fixture })).code, 0);
  // Outside NODE_ENV=test the fixture folder is ignored, so this shows the refusal,
  // not the guard order. The order (every --test guard before any file) is proven by
  // the allowlist test above: against the postgres database a file-first run would
  // refuse with "no migration history", not the allowlist reason.
  const result = await runCli("seed", ["--test"], { fixture, env: { NODE_ENV: "staging" } });
  assert.equal(result.code, 1);
  assert.match(result.output, /NODE_ENV must be development or test/);
  assert.deepEqual(await seedRows(), []);
});

test("db:seed refuses while migrations are pending, or before any migration has run", async () => {
  fixture = await seedFixture();
  const noHistory = await runCli("seed", [], { fixture });
  assert.equal(noHistory.code, 1);
  assert.match(noHistory.output, /no migration history/);
  assert.match(noHistory.output, /Next: run npm run db:migrate/);
  assert.equal((await runCli("migrate", [], { fixture })).code, 0);
  await fs.writeFile(path.join(fixture, "migrations", "0002_pending.sql"), "-- migrate:destructive\nCREATE TABLE pending_probe (id integer);");
  const pending = await runCli("seed", [], { fixture });
  assert.equal(pending.code, 1);
  assert.match(pending.output, /migrations are pending/);
  assert.deepEqual(await seedRows(), []);
});

test("db:seed waits on the advisory lock and seeds only after it is released", async () => {
  fixture = await seedFixture();
  assert.equal((await runCli("migrate", [], { fixture })).code, 0);
  const holder = await connectTestDatabase();
  let run;
  try {
    await holder.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    run = runCli("seed", [], { fixture });
    await waitForLockWaiter(client, { settled: run });
    assert.deepEqual(await seedRows(), []);
    await holder.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
    const result = await run;
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Waiting for another db:\* run/);
    assert.deepEqual(await seedRows(), ["default"]);
  } finally {
    try {
      // Never leave the seed child running into the next test's schema.
      const child = await run?.childReady;
      if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await run?.catch(() => {});
    } finally {
      await holder.end();
    }
  }
});
