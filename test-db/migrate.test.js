import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { connectTestDatabase, freshSchema } from "./helpers/testDb.js";
import { applyMigrations, planMigrations } from "../database/lib/migrator.js";

let client;
let root;

before(async () => {
  client = await connectTestDatabase();
  root = await fs.mkdtemp(path.join(os.tmpdir(), "glucoscope-migrations-"));
});

beforeEach(async () => {
  await freshSchema(client);
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = await fs.mkdtemp(path.join(os.tmpdir(), "glucoscope-migrations-"));
});

after(async () => {
  await client?.end();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

async function migration(name, sql) {
  await fs.writeFile(path.join(root, name), sql);
}

test("bootstrap creates schema_migrations with the reviewed constraints", async () => {
  await applyMigrations(client, root);
  const result = await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='schema_migrations' ORDER BY ordinal_position");
  assert.deepEqual(result.rows.map((row) => row.column_name), ["version", "filename", "checksum", "applied_at"]);
});

test("a successful migration is recorded and a changed checksum is refused", async () => {
  await migration("0001_create_probe.sql", "CREATE TABLE probe (id integer PRIMARY KEY);");
  await applyMigrations(client, root);
  await fs.writeFile(path.join(root, "0001_create_probe.sql"), "CREATE TABLE probe (id bigint PRIMARY KEY);");
  await assert.rejects(planMigrations(client, root), /checksum mismatch/);
});

test("a failed file rolls back and records nothing", async () => {
  await migration("0001_fail_probe.sql", "CREATE TABLE probe (id integer); SELECT 'leak-sentinel@example.com'::int;");
  await assert.rejects(applyMigrations(client, root), /Migration 0001_fail_probe.sql failed/);
  const tables = await client.query("SELECT to_regclass('public.probe') AS name");
  const rows = await client.query("SELECT count(*)::int AS count FROM public.schema_migrations");
  assert.equal(tables.rows[0].name, null);
  assert.equal(rows.rows[0].count, 0);
});

test("a missing or empty migrations folder applies nothing and exits successfully", async () => {
  const empty = path.join(root, "empty");
  await fs.mkdir(empty);
  assert.deepEqual(await applyMigrations(client, empty), []);
});

test("a migration that commits its own transaction is refused and not recorded", async () => {
  await migration("0001_self_commit.sql", "COMMIT; BEGIN; CREATE TABLE probe (id integer);");
  await assert.rejects(applyMigrations(client, root), /ended the runner transaction/);
  const rows = await client.query("SELECT count(*)::int AS count FROM public.schema_migrations");
  assert.equal(rows.rows[0].count, 0);
});

test("a migration that rolls back and begins again is refused", async () => {
  await migration("0001_self_rollback.sql", "ROLLBACK; BEGIN; CREATE TABLE probe (id integer);");
  await assert.rejects(applyMigrations(client, root), /ended the runner transaction/);
  const rows = await client.query("SELECT count(*)::int AS count FROM public.schema_migrations");
  assert.equal(rows.rows[0].count, 0);
});

test("a destructive migration requires explicit confirmation", async () => {
  await migration("0001_drop_probe.sql", "-- migrate:destructive\nCREATE TABLE probe (id integer);");
  await assert.rejects(applyMigrations(client, root), /destructive migration/);
  assert.deepEqual(await applyMigrations(client, root, { confirmDestructive: true }).then((x) => x.map((m) => m.filename)), ["0001_drop_probe.sql"]);
});

test("a no-transaction migration can create a concurrent index and is recorded", async () => {
  await migration("0001_probe.sql", "CREATE TABLE probe (id integer); INSERT INTO probe VALUES (1);");
  await migration("0002_probe_index.sql", "-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY probe_id_idx ON probe (id);");
  await applyMigrations(client, root);
  const result = await client.query("SELECT count(*)::int AS count FROM schema_migrations");
  assert.equal(result.rows[0].count, 2);
});

test("invalid indexes are refused before the next migration", async () => {
  await migration("0001_probe.sql", "CREATE TABLE probe (id integer); INSERT INTO probe VALUES (1), (1);");
  await migration("0002_bad_index.sql", "-- migrate:no-transaction\nCREATE UNIQUE INDEX CONCURRENTLY probe_unique_idx ON probe (id);");
  await assert.rejects(applyMigrations(client, root), /failed/);
  await assert.rejects(planMigrations(client, root), /invalid index/);
});

test("bad names, duplicate versions, and out-of-order files are refused before apply", async () => {
  await migration("bad-name.sql", "SELECT 1");
  await assert.rejects(planMigrations(client, root), /invalid file name/);
  await fs.rm(path.join(root, "bad-name.sql"));
  await migration("0001_one.sql", "CREATE TABLE one (id integer)");
  await migration("0001_two.sql", "CREATE TABLE two (id integer)");
  await assert.rejects(planMigrations(client, root), /duplicate version/);
});

test("a pending migration below the highest applied version is refused", async () => {
  await migration("0002_late.sql", "CREATE TABLE late_probe (id integer);");
  await applyMigrations(client, root);
  await migration("0001_early.sql", "CREATE TABLE early_probe (id integer);");
  await assert.rejects(planMigrations(client, root), /below the highest applied version/);
});

test("applied files cannot be missing or renamed", async () => {
  await migration("0001_stable.sql", "CREATE TABLE stable_probe (id integer);");
  await applyMigrations(client, root);
  await fs.rm(path.join(root, "0001_stable.sql"));
  await assert.rejects(planMigrations(client, root), /applied file .*missing/);
  await fs.writeFile(path.join(root, "0001_renamed.sql"), "CREATE TABLE stable_probe (id integer);");
  await assert.rejects(planMigrations(client, root), /was renamed/);
});

test("unknown and misplaced migration markers are refused", async () => {
  await migration("0001_unknown.sql", "-- migrate:unknown\nSELECT 1;");
  await assert.rejects(planMigrations(client, root), /unknown migration marker/);
  await fs.rm(path.join(root, "0001_unknown.sql"));
  await migration("0001_misplaced.sql", "SELECT 1;\n-- migrate:no-transaction\n");
  await assert.rejects(planMigrations(client, root), /marker is misplaced/);
});

test("a database with public objects but no migration history is refused", async () => {
  await client.query("CREATE TABLE existing_probe (id integer)");
  await migration("0001_new.sql", "SELECT 1;");
  await assert.rejects(planMigrations(client, root), /tables but no migration history/);
});

test("a standalone ROLLBACK is refused and not recorded", async () => {
  await migration("0001_rollback.sql", "ROLLBACK;");
  await assert.rejects(applyMigrations(client, root), /ended the runner transaction/);
  assert.equal((await client.query("SELECT count(*)::int AS count FROM schema_migrations")).rows[0].count, 0);
});
