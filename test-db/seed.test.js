// The seed loader, in-process with fixture files (owner call 1: the real seed rows
// and their checks belong to schema v1, T-013). The spawned db:seed CLI, its lock
// and its guards are tested in cli.test.js.
import { test, before, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { connectTestDatabase, fixtureDir, freshSchema, removeDir } from "./helpers/testDb.js";
import { applyMigrations } from "../database/lib/migrator.js";
import { runSeed } from "../database/lib/seeder.js";
import { findForbiddenSeedWrites } from "./helpers/seedCheck.js";

const SENTINEL = "leak-sentinel@example.com";
const SCHEMA = [
  "CREATE TABLE site_settings (key text PRIMARY KEY, value text NOT NULL);",
  "CREATE TABLE event_types (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL UNIQUE);",
].join("\n");
// The two ADR 0002 seed patterns, shaped like the rows schema v1 will write.
const SEED = [
  "INSERT INTO site_settings (key, value) VALUES ('site_name', 'Glucoscope') ON CONFLICT DO NOTHING;",
  "INSERT INTO event_types (name) SELECT v FROM (VALUES ('meal'), ('insulin')) AS t(v) WHERE NOT EXISTS (SELECT 1 FROM event_types);",
].join("\n");

let client;
let root;
let opts;

before(async () => { client = await connectTestDatabase(); });
beforeEach(async () => {
  await freshSchema(client);
  root = await fixtureDir({ migrations: { "0001_seed_schema.sql": SCHEMA }, seed: SEED });
  opts = { migrationDir: path.join(root, "migrations"), seedPath: path.join(root, "seed.sql"), testSeedPath: path.join(root, "seed-test.sql") };
  await applyMigrations(client, opts.migrationDir);
});
afterEach(async () => { await removeDir(root); });
after(async () => { await client?.end(); });

const settings = async () => (await client.query("SELECT key, value FROM site_settings ORDER BY key")).rows.map((r) => `${r.key}=${r.value}`);
const types = async () => (await client.query("SELECT name FROM event_types ORDER BY name")).rows.map((r) => r.name);

test("seed patterns rerun changes nothing", async () => {
  await runSeed(client, opts);
  await runSeed(client, opts);
  assert.deepEqual(await settings(), ["site_name=Glucoscope"]);
  assert.deepEqual(await types(), ["insulin", "meal"]);
});

test("seed keeps an edited settings row (ON CONFLICT DO NOTHING)", async () => {
  await runSeed(client, opts);
  await client.query("UPDATE site_settings SET value = 'My Glucose' WHERE key = 'site_name'");
  await runSeed(client, opts);
  assert.deepEqual(await settings(), ["site_name=My Glucose"]);
});

test("seed does not recreate a renamed type (insert-only-when-empty)", async () => {
  await runSeed(client, opts);
  await client.query("UPDATE event_types SET name = 'food' WHERE name = 'meal'");
  await runSeed(client, opts);
  assert.deepEqual(await types(), ["food", "insulin"]);
});

test("a failing seed applies nothing and logs only the code", async (t) => {
  await fs.writeFile(opts.seedPath, `INSERT INTO site_settings VALUES ('probe', 'x'); SELECT '${SENTINEL}'::int;`);
  const logged = t.mock.method(console, "error", () => {});
  await assert.rejects(runSeed(client, opts), (err) => {
    assert.match(err.message, /Seed seed\.sql failed \(SQLSTATE 22P02\)/);
    assert.match(err.message, /\nNext: fix the seed file/);
    assert.doesNotMatch(err.message, /leak-sentinel/);
    return true;
  });
  const logText = logged.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  assert.match(logText, /22P02/);
  assert.doesNotMatch(logText, /leak-sentinel/);
  assert.deepEqual(await settings(), []);
});

test("each seed file runs in its own transaction: a failing test seed keeps the committed default seed", async (t) => {
  t.mock.method(console, "error", () => {});
  await fs.writeFile(opts.testSeedPath, "INSERT INTO site_settings VALUES ('test_only', 'x'); SELECT 'x'::int;");
  await assert.rejects(runSeed(client, { ...opts, includeTest: true }), /Seed seed-test\.sql failed/);
  assert.deepEqual(await settings(), ["site_name=Glucoscope"]);
});

test("a seed file that ends its own transaction is refused", async () => {
  await fs.writeFile(opts.seedPath, "INSERT INTO site_settings VALUES ('probe', 'x'); COMMIT;");
  await assert.rejects(runSeed(client, opts), /Seed seed\.sql ended its own transaction[\s\S]*\nNext: /);
});

test("plain seed never loads seed-test.sql; includeTest loads it", async () => {
  await fs.writeFile(opts.testSeedPath, "INSERT INTO site_settings VALUES ('test_only', 'x');");
  await runSeed(client, opts);
  assert.deepEqual(await settings(), ["site_name=Glucoscope"]);
  await runSeed(client, { ...opts, includeTest: true });
  assert.deepEqual(await settings(), ["site_name=Glucoscope", "test_only=x"]);
});

test("seed refuses while migrations are pending", async () => {
  await fs.writeFile(path.join(opts.migrationDir, "0002_pending.sql"), "CREATE TABLE pending_probe (id integer);");
  await assert.rejects(runSeed(client, opts), /migrations are pending[\s\S]*Next: run npm run db:migrate/);
  assert.deepEqual(await settings(), []);
});

// --- the shipped seed files never write users or session ------------------------------

test("seed.sql and seed-test.sql never touch users or session", async () => {
  for (const filename of ["seed.sql", "seed-test.sql"]) {
    const sql = await fs.readFile(new URL(`../database/${filename}`, import.meta.url), "utf8");
    assert.deepEqual(findForbiddenSeedWrites(sql), [], filename);
  }
});

test("the users/session checker flags every forbidden write form", () => {
  for (const sql of [
    "INSERT INTO users (id) VALUES (1);",
    'insert into public."users" (id) values (1);',
    'INSERT INTO "session"(sid) VALUES (1);',
    "INSERT INTO session VALUES (1);",
    "COPY users FROM stdin;",
    "UPDATE session SET sess = '{}';",
    "TRUNCATE users;",
    "TRUNCATE TABLE ONLY public.users;",
    "DELETE FROM users;",
    'MERGE INTO "session" s USING x ON true WHEN MATCHED THEN DELETE;',
    "UPDATE public.users SET name = 'x';",
  ]) {
    assert.notDeepEqual(findForbiddenSeedWrites(sql), [], `not flagged: ${sql}`);
  }
});

test("the users/session checker does not flag other tables or comments", () => {
  for (const sql of [
    "INSERT INTO user_roles (id) VALUES (1);",
    "INSERT INTO sessions_log (id) VALUES (1);",
    "-- users and session rows are never seeded\nSELECT 1;",
    "INSERT INTO site_settings (key, value) VALUES ('session_timeout', '30');",
  ]) {
    assert.deepEqual(findForbiddenSeedWrites(sql), [], `flagged: ${sql}`);
  }
});
