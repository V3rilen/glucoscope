import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

function run(file, args, overrides = {}) {
  const child = spawn(process.execPath, [file, ...args], {
    cwd: new URL("..", import.meta.url),
    env: { PATH: process.env.PATH, DATABASE_URL: process.env.TEST_DATABASE_URL, NODE_ENV: "test", ...overrides },
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  return new Promise((resolve) => child.on("exit", (code) => resolve({ code, output })));
}

test("reset refuses without --yes and names the next step", async () => {
  const result = await run("database/reset.js", []);
  assert.notEqual(result.code, 0);
  assert.match(result.output, /without --yes/);
  assert.match(result.output, /Next:/);
});

test("reset and test seed refuse the production database name", async () => {
  for (const [file, args] of [["database/reset.js", ["--yes"]], ["database/seed.js", ["--test"]]]) {
    const result = await run(file, args, { DATABASE_URL: process.env.TEST_DATABASE_URL.replace(/glucoscope_test$/, "postgres") });
    assert.notEqual(result.code, 0);
    assert.match(result.output, /allowlist/);
    assert.match(result.output, /Next:/);
  }
});

test("reset --yes recreates the public schema and exits successfully", async () => {
  const result = await run("database/reset.js", ["--yes"], { NODE_ENV: "test" });
  assert.equal(result.code, 0, result.output);
  const { Client } = await import("pg");
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  try {
    const schema = await client.query("SELECT to_regclass('public.schema_migrations') AS name");
    assert.equal(schema.rows[0].name, "schema_migrations");
  } finally { await client.end(); }
});

test("reset rolls back the schema replacement when a migration fails", async () => {
  const migrations = path.resolve(new URL("../database/migrations", import.meta.url).pathname);
  await fs.mkdir(migrations, { recursive: true });
  const file = path.join(migrations, "0001_reset_fail.sql");
  await fs.writeFile(file, "CREATE TABLE reset_probe (id integer); SELECT 'leak-sentinel@example.com'::int;");
  try {
    const result = await run("database/reset.js", ["--yes"], { NODE_ENV: "test" });
    assert.notEqual(result.code, 0);
    assert.match(result.output, /Next:/);
    assert.doesNotMatch(result.output, /leak-sentinel@example.com/);
    const { Client } = await import("pg");
    const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await client.connect();
    try {
      assert.equal((await client.query("SELECT to_regclass('public.schema_migrations') AS name")).rows[0].name, "schema_migrations");
      assert.equal((await client.query("SELECT to_regclass('public.reset_probe') AS name")).rows[0].name, null);
    } finally { await client.end(); }
  } finally { await fs.rm(file, { force: true }); }
});

test("reset supports a no-transaction migration with the documented boundary", async () => {
  const migrations = path.resolve(new URL("../database/migrations", import.meta.url).pathname);
  await fs.mkdir(migrations, { recursive: true });
  await fs.writeFile(path.join(migrations, "0001_reset_table.sql"), "CREATE TABLE reset_index_probe (id integer);");
  await fs.writeFile(path.join(migrations, "0002_reset_index.sql"), "-- migrate:no-transaction\nCREATE INDEX CONCURRENTLY reset_index ON reset_index_probe (id);");
  try {
    const result = await run("database/reset.js", ["--yes"], { NODE_ENV: "test" });
    assert.equal(result.code, 0, result.output);
    const { Client } = await import("pg");
    const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
    await client.connect();
    try { assert.equal((await client.query("SELECT to_regclass('public.reset_index') AS name")).rows[0].name, "reset_index"); }
    finally { await client.end(); }
  } finally {
    await fs.rm(path.join(migrations, "0001_reset_table.sql"), { force: true });
    await fs.rm(path.join(migrations, "0002_reset_index.sql"), { force: true });
  }
});
