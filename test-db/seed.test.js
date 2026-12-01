import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { connectTestDatabase, freshSchema } from "./helpers/testDb.js";
import { applyMigrations } from "../database/lib/migrator.js";
import { runSeed } from "../database/lib/seeder.js";
import { withMigrationLock } from "../database/lib/lock.js";

let client;
let root;
before(async () => { client = await connectTestDatabase(); root = await fs.mkdtemp(path.join(os.tmpdir(), "glucoscope-seed-")); });
beforeEach(async () => {
  await freshSchema(client);
  if (root) await fs.rm(root, { recursive: true, force: true });
  root = await fs.mkdtemp(path.join(os.tmpdir(), "glucoscope-seed-"));
  await fs.mkdir(path.join(root, "migrations"));
  await fs.writeFile(path.join(root, "migrations", "0001_seed_probe.sql"), "CREATE TABLE seed_probe (name text PRIMARY KEY, value integer NOT NULL);");
  await applyMigrations(client, path.join(root, "migrations"));
});
after(async () => { await client?.end(); if (root) await fs.rm(root, { recursive: true, force: true }); });

async function seedFile(name, sql) { const file = path.join(root, name); await fs.writeFile(file, sql); return file; }

test("seed patterns rerun changes nothing", async () => {
  const seed = await seedFile("seed.sql", "INSERT INTO seed_probe VALUES ('default', 1) ON CONFLICT DO NOTHING;");
  const testSeed = await seedFile("seed-test.sql", "");
  const opts = { migrationDir: path.join(root, "migrations"), seedPath: seed, testSeedPath: testSeed };
  await runSeed(client, opts); await runSeed(client, opts);
  const result = await client.query("SELECT count(*)::int AS count FROM seed_probe");
  assert.equal(result.rows[0].count, 1);
});

test("a failing seed applies nothing", async () => {
  const seed = await seedFile("seed.sql", "INSERT INTO seed_probe VALUES ('leak-sentinel@example.com', 1); SELECT 'leak-sentinel@example.com'::int;");
  const testSeed = await seedFile("seed-test.sql", "");
  await assert.rejects(runSeed(client, { migrationDir: path.join(root, "migrations"), seedPath: seed, testSeedPath: testSeed }), /Seed seed.sql failed/);
  const result = await client.query("SELECT count(*)::int AS count FROM seed_probe");
  assert.equal(result.rows[0].count, 0);
});

test("plain seed never loads seed-test.sql", async () => {
  const seed = await seedFile("seed.sql", "");
  const testSeed = await seedFile("seed-test.sql", "INSERT INTO seed_probe VALUES ('test-only', 2);");
  const opts = { migrationDir: path.join(root, "migrations"), seedPath: seed, testSeedPath: testSeed };
  await runSeed(client, opts);
  assert.equal((await client.query("SELECT count(*)::int AS count FROM seed_probe")).rows[0].count, 0);
  await runSeed(client, { ...opts, includeTest: true });
  assert.equal((await client.query("SELECT count(*)::int AS count FROM seed_probe")).rows[0].count, 1);
});

test("seed refuses while migrations are pending", async () => {
  await fs.writeFile(path.join(root, "migrations", "0002_pending.sql"), "CREATE TABLE pending_probe (id integer);");
  const seed = await seedFile("seed.sql", "");
  const testSeed = await seedFile("seed-test.sql", "");
  await assert.rejects(runSeed(client, { migrationDir: path.join(root, "migrations"), seedPath: seed, testSeedPath: testSeed }), /migrations are pending/);
});

test("the shipped seed files do not write users or session rows", async () => {
  for (const filename of ["seed.sql", "seed-test.sql"]) {
    const sql = await fs.readFile(new URL(`../database/${filename}`, import.meta.url), "utf8");
    assert.doesNotMatch(sql, /\b(?:INSERT\s+INTO\s+(?:public\.)?(?:users|"users"|session|"session")|COPY\s+(?:users|"users")|UPDATE\s+(?:session|"session")|TRUNCATE\s+(?:users|"users")|DELETE\s+FROM\s+(?:users|"users")|MERGE\s+INTO\s+(?:session|"session"))\b/i);
  }
});

test("a seed run waits for the migration advisory lock", async () => {
  const { connectTestDatabase } = await import("./helpers/testDb.js");
  const other = await connectTestDatabase();
  let acquired;
  const acquiredPromise = new Promise((resolve) => { acquired = resolve; });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const first = withMigrationLock(client, () => { acquired(); return held; });
  await acquiredPromise;
  let finished = false;
  const seed = await seedFile("seed.sql", "");
  const second = withMigrationLock(other, async () => { finished = true; await runSeed(other, { migrationDir: path.join(root, "migrations"), seedPath: seed, testSeedPath: seed }); });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(finished, false);
  release();
  await first;
  await second;
  await other.end();
});
