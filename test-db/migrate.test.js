// The migration runner, in-process against glucoscope_test. Fixtures live in a
// fresh temporary folder per test. The spawned db:migrate CLI is in cli.test.js.
import { test, before, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { connectTestDatabase, fixtureDir, freshSchema, historyVersions, removeDir, tableExists } from "./helpers/testDb.js";
import { applyMigrations, planMigrations } from "../database/lib/migrator.js";

const SENTINEL = "leak-sentinel@example.com";
let client;
let root;
let dir;

before(async () => { client = await connectTestDatabase(); });
beforeEach(async () => {
  await freshSchema(client);
  root = await fixtureDir();
  dir = path.join(root, "migrations");
});
afterEach(async () => { await removeDir(root); });
after(async () => { await client?.end(); });

const migration = (name, sql) => fs.writeFile(path.join(dir, name), sql);

function refusedWith(promise, reason) {
  return assert.rejects(promise, (err) => {
    assert.equal(err.kind, "refusal");
    assert.match(err.message, reason);
    assert.match(err.message, /\nNext: /);
    return true;
  });
}

async function indexValid(name) {
  const result = await client.query("SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = $1", [name]);
  return result.rows[0]?.indisvalid;
}

// --- bootstrap and success ------------------------------------------------------------

test("bootstrap creates schema_migrations with the reviewed constraints", async () => {
  assert.deepEqual(await applyMigrations(client, dir), []);
  const columns = await client.query("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'schema_migrations' ORDER BY ordinal_position");
  assert.deepEqual(columns.rows.map((r) => [r.column_name, r.data_type, r.is_nullable]), [
    ["version", "integer", "NO"],
    ["filename", "text", "NO"],
    ["checksum", "text", "NO"],
    ["applied_at", "timestamp with time zone", "NO"],
  ]);
  const constraints = await client.query("SELECT contype, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'public.schema_migrations'::regclass ORDER BY contype, def");
  const defs = constraints.rows.map((r) => `${r.contype} ${r.def}`);
  assert.ok(defs.includes("p PRIMARY KEY (version)"), defs.join("; "));
  assert.ok(defs.includes("u UNIQUE (filename)"), defs.join("; "));
  assert.ok(defs.some((d) => /^c CHECK \(\(\(version >= 1\) AND \(version <= 9999\)\)\)$/.test(d)), defs.join("; "));
  assert.ok(defs.some((d) => /^c CHECK \(\(checksum ~ '\^\[0-9a-f\]\{64\}\$'::text\)\)$/.test(d)), defs.join("; "));
});

test("a successful migration is applied and recorded with its checksum", async () => {
  await migration("0001_create_probe.sql", "CREATE TABLE probe (id integer PRIMARY KEY);");
  await applyMigrations(client, dir);
  const row = (await client.query("SELECT version, filename, checksum FROM schema_migrations")).rows[0];
  assert.equal(row.version, 1);
  assert.equal(row.filename, "0001_create_probe.sql");
  assert.match(row.checksum, /^[0-9a-f]{64}$/);
  assert.equal(await tableExists(client, "probe"), true);
});

test("a missing or empty migrations folder applies nothing", async () => {
  assert.deepEqual(await applyMigrations(client, dir), []);
  assert.deepEqual(await applyMigrations(client, path.join(root, "does-not-exist")), []);
  assert.deepEqual(await historyVersions(client), []);
});

// --- failures and transaction control -------------------------------------------------

test("a failing file rolls back, records nothing, and logs only the code", async (t) => {
  await migration("0001_fail_probe.sql", `CREATE TABLE probe (id integer); SELECT '${SENTINEL}'::int;`);
  const logged = t.mock.method(console, "error", () => {});
  await assert.rejects(applyMigrations(client, dir), (err) => {
    assert.equal(err.kind, "failure");
    assert.match(err.message, /0001_fail_probe\.sql failed \(SQLSTATE 22P02\)/);
    assert.match(err.message, /\nNext: fix the file/);
    assert.doesNotMatch(err.message, /leak-sentinel/);
    return true;
  });
  const logText = logged.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  assert.match(logText, /22P02/);
  assert.doesNotMatch(logText, /leak-sentinel/);
  assert.equal(await tableExists(client, "probe"), false);
  assert.deepEqual(await historyVersions(client), []);
});

for (const [label, sql] of [
  ["COMMIT", "CREATE TABLE probe (id integer); COMMIT;"],
  ["END", "CREATE TABLE probe (id integer); END;"],
  ["ROLLBACK", "ROLLBACK;"],
  ["COMMIT; BEGIN;", "COMMIT; BEGIN; CREATE TABLE probe (id integer);"],
  ["ROLLBACK; BEGIN;", "ROLLBACK; BEGIN; CREATE TABLE probe (id integer);"],
  ["COMMIT AND CHAIN", "CREATE TABLE probe (id integer); COMMIT AND CHAIN;"],
]) {
  test(`a file that runs ${label} is refused and not recorded`, async () => {
    await migration("0001_self_ended.sql", sql);
    await refusedWith(applyMigrations(client, dir), /ended the runner transaction/);
    assert.deepEqual(await historyVersions(client), []);
    assert.equal(client.getTransactionStatus(), "I");
  });
}

test("a file that errors after its own COMMIT says earlier statements may be committed", async (t) => {
  t.mock.method(console, "error", () => {});
  await migration("0001_commit_then_fail.sql", "CREATE TABLE committed_probe (id integer); COMMIT; SELECT 'x'::int;");
  await assert.rejects(applyMigrations(client, dir), /after ending the runner transaction itself[\s\S]*may already be committed[\s\S]*\nNext: inspect the schema/);
  assert.deepEqual(await historyVersions(client), []);
  assert.equal(await tableExists(client, "committed_probe"), true);
});

test("a file that errors after COMMIT; BEGIN; says earlier statements may be committed", async (t) => {
  t.mock.method(console, "error", () => {});
  await migration("0001_commit_begin_fail.sql", "CREATE TABLE committed_probe (id integer); COMMIT; BEGIN; SELECT 'x'::int;");
  await assert.rejects(applyMigrations(client, dir), /after ending the runner transaction itself[\s\S]*may already be committed/);
  assert.equal(client.getTransactionStatus(), "I");
  assert.deepEqual(await historyVersions(client), []);
  assert.equal(await tableExists(client, "committed_probe"), true);
});

test("a failing file that only errors says its transaction was rolled back", async (t) => {
  t.mock.method(console, "error", () => {});
  await migration("0001_plain_fail.sql", "CREATE TABLE probe (id integer); SELECT 'x'::int;");
  await assert.rejects(applyMigrations(client, dir), /Its transaction was rolled back and nothing was recorded\.\nNext: fix the file, then rerun npm run db:migrate\./);
});

// --- destructive ----------------------------------------------------------------------

test("refuses a destructive file without confirmation, applying nothing, and applies it with confirmation", async () => {
  await migration("0001_drop_probe.sql", "-- migrate:destructive\nCREATE TABLE probe (id integer);");
  await refusedWith(applyMigrations(client, dir), /Refusing destructive migration 0001_drop_probe\.sql[\s\S]*No backup is taken until T-010/);
  assert.equal(await tableExists(client, "probe"), false);
  assert.deepEqual(await historyVersions(client), []);
  await applyMigrations(client, dir, { confirmDestructive: true });
  assert.deepEqual(await historyVersions(client), [1]);
});

// --- no-transaction and invalid indexes -----------------------------------------------

test("a no-transaction file runs CREATE INDEX CONCURRENTLY and is recorded", async () => {
  await migration("0001_probe.sql", "CREATE TABLE probe (id integer); INSERT INTO probe VALUES (1);");
  await migration("0002_probe_index.sql", "-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY probe_id_idx ON probe (id);");
  await applyMigrations(client, dir);
  assert.deepEqual(await historyVersions(client), [1, 2]);
  assert.equal(await indexValid("probe_id_idx"), true);
});

test("a two-statement no-transaction file with CONCURRENTLY is rejected and not recorded", async (t) => {
  t.mock.method(console, "error", () => {});
  await migration("0001_probe.sql", "CREATE TABLE probe (id integer);");
  await migration("0002_two.sql", "-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY probe_a ON probe (id); CREATE INDEX CONCURRENTLY probe_b ON probe (id);");
  await assert.rejects(applyMigrations(client, dir), /0002_two\.sql failed \(SQLSTATE 25001\)[\s\S]*ran outside a transaction/);
  assert.deepEqual(await historyVersions(client), [1]);
});

test("a no-transaction file that opens a transaction and then fails is rolled back", async (t) => {
  t.mock.method(console, "error", () => {});
  await migration("0001_open_fail.sql", "-- migrate:no-transaction\nBEGIN; CREATE TABLE open_probe (id integer); SELECT 'x'::int;");
  await assert.rejects(applyMigrations(client, dir), /ran outside a transaction/);
  assert.equal(client.getTransactionStatus(), "I");
  assert.equal(await tableExists(client, "open_probe"), false);
  assert.deepEqual(await historyVersions(client), []);
});

test("a no-transaction file that leaves a transaction open is rolled back and not recorded", async () => {
  await migration("0001_open.sql", "-- migrate:no-transaction\nBEGIN; CREATE TABLE open_probe (id integer);");
  await refusedWith(applyMigrations(client, dir), /left a transaction open/);
  assert.equal(client.getTransactionStatus(), "I");
  assert.equal(await tableExists(client, "open_probe"), false);
  assert.deepEqual(await historyVersions(client), []);
});

test("a no-transaction file that leaves an invalid index is refused and not recorded", async (t) => {
  t.mock.method(console, "error", () => {});
  await migration("0001_probe.sql", "CREATE TABLE probe (id integer); INSERT INTO probe VALUES (1), (1);");
  await migration("0002_bad_index.sql", "-- migrate:no-transaction\nCREATE UNIQUE INDEX CONCURRENTLY probe_unique_idx ON probe (id);");
  await assert.rejects(applyMigrations(client, dir), /0002_bad_index\.sql failed \(SQLSTATE 23505\)[\s\S]*invalid index/);
  assert.deepEqual(await historyVersions(client), [1]);
  assert.equal(await indexValid("probe_unique_idx"), false);
  await refusedWith(applyMigrations(client, dir), /invalid index public\.probe_unique_idx remains[\s\S]*Next: run DROP INDEX CONCURRENTLY public\.probe_unique_idx;/);
  assert.deepEqual(await historyVersions(client), [1]);
});

// --- validation before anything is applied ---------------------------------------------

test("refuses everything when any pending file is invalid: nothing is applied", async () => {
  await migration("0001_valid.sql", "CREATE TABLE valid_probe (id integer);");
  await migration("0002_bad.sql", "SELECT 1;\n-- migrate:no-transaction\n");
  await refusedWith(applyMigrations(client, dir), /marker is misplaced/);
  assert.equal(await tableExists(client, "valid_probe"), false);
  assert.deepEqual(await historyVersions(client), []);
});

const refusals = [
  ["a bad file name", { "bad-name.sql": "SELECT 1;" }, /invalid file name bad-name\.sql/],
  ["version 0000", { "0000_zero.sql": "SELECT 1;" }, /version 0000 is not allowed/],
  ["a duplicate version", { "0001_one.sql": "SELECT 1;", "0001_two.sql": "SELECT 1;" }, /duplicate version 0001/],
  ["an unknown marker", { "0001_unknown.sql": "-- migrate:unknown\nSELECT 1;" }, /unknown or malformed migration marker on line 1/],
  ["a misplaced marker", { "0001_misplaced.sql": "SELECT 1;\n-- migrate:no-transaction\n" }, /marker is misplaced on line 2/],
  ["a marker with no space", { "0001_typo.sql": "--migrate:destructive\nSELECT 1;" }, /unknown or malformed migration marker/],
  ["a capitalised marker", { "0001_typo.sql": "-- Migrate:destructive\nSELECT 1;" }, /unknown or malformed migration marker/],
  ["a marker after a byte-order mark", { "0001_bom.sql": "\uFEFF-- migrate:destructive\nSELECT 1;" }, /unknown or malformed migration marker/],
];
for (const [label, files, reason] of refusals) {
  test(`refuses ${label} before applying anything`, async () => {
    await migration("0009_valid.sql", "CREATE TABLE valid_probe (id integer);");
    for (const [name, sql] of Object.entries(files)) await migration(name, sql);
    await refusedWith(applyMigrations(client, dir), reason);
    assert.equal(await tableExists(client, "valid_probe"), false);
    assert.deepEqual(await historyVersions(client), []);
  });
}

test("refuses an applied file that is missing", async () => {
  await migration("0001_stable.sql", "CREATE TABLE stable_probe (id integer);");
  await applyMigrations(client, dir);
  await fs.rm(path.join(dir, "0001_stable.sql"));
  await refusedWith(planMigrations(client, dir), /applied file 0001_stable\.sql is missing[\s\S]*Next: restore database\/migrations\/0001_stable\.sql/);
});

test("refuses an applied file that was renamed", async () => {
  await migration("0001_stable.sql", "CREATE TABLE stable_probe (id integer);");
  await applyMigrations(client, dir);
  await fs.rename(path.join(dir, "0001_stable.sql"), path.join(dir, "0001_renamed.sql"));
  await refusedWith(planMigrations(client, dir), /applied migration 1 was renamed/);
});

test("refuses an applied file whose checksum changed", async () => {
  await migration("0001_probe.sql", "CREATE TABLE probe (id integer);");
  await applyMigrations(client, dir);
  await migration("0001_probe.sql", "CREATE TABLE probe (id bigint);");
  await refusedWith(planMigrations(client, dir), /checksum mismatch for 0001_probe\.sql/);
});

test("refuses a pending file numbered below the highest applied version", async () => {
  await migration("0002_late.sql", "CREATE TABLE late_probe (id integer);");
  await applyMigrations(client, dir);
  await migration("0001_early.sql", "CREATE TABLE early_probe (id integer);");
  await refusedWith(applyMigrations(client, dir), /0001_early\.sql is below the highest applied version/);
  assert.equal(await tableExists(client, "early_probe"), false);
});

test("refuses a database that has tables but no migration history", async () => {
  await client.query("CREATE TABLE existing_probe (id integer)");
  await migration("0001_new.sql", "CREATE TABLE new_probe (id integer);");
  await refusedWith(applyMigrations(client, dir), /tables but no migration history[\s\S]*Next: rebuild it with npm run db:reset -- --yes/);
  assert.equal(await tableExists(client, "new_probe"), false);
});
