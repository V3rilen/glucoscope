// The real database/seed.sql against the real migrations (T-013). The fixture-based
// seed.test.js proves the loader; this file proves the actual default rows.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { connectTestDatabase, freshSchema, runCli } from "./helpers/testDb.js";
import { applyMigrations } from "../database/lib/migrator.js";
import { runSeed } from "../database/lib/seeder.js";
import { findForbiddenSeedWrites } from "./helpers/seedCheck.js";

const DB = path.resolve(import.meta.dirname, "../database");
const opts = { migrationDir: path.join(DB, "migrations"), seedPath: path.join(DB, "seed.sql"), testSeedPath: path.join(DB, "seed-test.sql") };
let client;

before(async () => { client = await connectTestDatabase(); });
beforeEach(async () => {
  await client.query("ROLLBACK"); // clears a transaction a failed assertion left open
  await freshSchema(client);
  await applyMigrations(client, opts.migrationDir);
});
after(async () => { await client?.end(); });

const snapshot = async () => {
  const out = {};
  for (const [table, order] of [["roles", "id"], ["site_settings", "id"], ["event_types", "id"], ["articles", "id"]]) {
    out[table] = (await client.query(`SELECT * FROM ${table} ORDER BY ${order}`)).rows;
  }
  return out;
};
const count = async (table) => (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

test("seed writes exactly the reviewed default rows", async () => {
  await runSeed(client, opts);
  const snap = await snapshot();
  assert.deepEqual(snap.roles.map((r) => r.name), ["admin", "clinician", "user"]);
  assert.deepEqual(snap.event_types.map((r) => [r.name, r.unit, r.is_active]), [["Carbs", "g", true], ["Insulin", "u", true], ["Exercise", "min", true]]);
  assert.equal(snap.site_settings.length, 1);
  const { updated_at, ...settings } = snap.site_settings[0];
  assert.ok(updated_at instanceof Date);
  assert.deepEqual(settings, { id: 1, default_units: "mgdl", default_target_low: 70, default_target_high: 180, urgent_low: 54, urgent_high: 250, registration_open: true });
  // T-023: one published starter article with no author.
  assert.deepEqual(snap.articles.map((a) => [a.title, a.slug, a.status, a.author_id]), [["Connect xDrip+ to Glucoscope", "connect-xdrip-to-glucoscope", "published", null]]);
});

test("seed run twice changes nothing, ids included", async () => {
  await runSeed(client, opts);
  const first = await snapshot();
  await runSeed(client, opts);
  assert.deepEqual(await snapshot(), first);
});

test("seed creates no accounts or sessions", async () => {
  await runSeed(client, opts);
  await runSeed(client, { ...opts, includeTest: true });
  assert.equal(await count("users"), 0);
  assert.equal(await count("session"), 0);
});

test("seed keeps an edited site_settings row", async () => {
  await runSeed(client, opts);
  await client.query("UPDATE site_settings SET registration_open = false, default_target_low = 80");
  await runSeed(client, opts);
  const row = (await client.query("SELECT registration_open, default_target_low FROM site_settings")).rows[0];
  assert.deepEqual(row, { registration_open: false, default_target_low: 80 });
});

test("seed does not recreate a renamed event type", async () => {
  await runSeed(client, opts);
  await client.query("UPDATE event_types SET name = 'Food' WHERE name = 'Carbs'");
  await runSeed(client, opts);
  const names = (await client.query("SELECT name FROM event_types ORDER BY id")).rows.map((r) => r.name);
  assert.deepEqual(names, ["Food", "Insulin", "Exercise"]);
});

test("edge: deleting every event type makes the next seed recreate the three defaults", async () => {
  await runSeed(client, opts);
  await client.query("DELETE FROM event_types");
  await runSeed(client, opts);
  assert.deepEqual((await client.query("SELECT name FROM event_types ORDER BY name")).rows.map((r) => r.name), ["Carbs", "Exercise", "Insulin"]);
});

test("a type that events use cannot be deleted, so the seed edge needs unused types", async () => {
  await runSeed(client, opts);
  await client.query("BEGIN");
  const role = (await client.query("SELECT id FROM roles WHERE name = 'user'")).rows[0].id;
  const user = (await client.query("INSERT INTO users (email, password_hash, display_name, role_id) VALUES ('e@example.test', 'x', 'E', $1) RETURNING id", [role])).rows[0].id;
  await client.query("INSERT INTO events (user_id, event_type_id, event_time, amount) SELECT $1, id, now(), 1 FROM event_types WHERE name = 'Carbs'", [user]);
  await assert.rejects(client.query("DELETE FROM event_types"), { code: "23503" });
  await client.query("ROLLBACK");
});

test("seed with the other seed file still leaves the defaults alone", async () => {
  await runSeed(client, opts);
  const first = await snapshot();
  await runSeed(client, { ...opts, includeTest: true });
  assert.deepEqual(await snapshot(), first);
});

test("the static check passes on both real seed files, and the files hold no transaction control", async () => {
  for (const file of [opts.seedPath, opts.testSeedPath]) {
    const sql = await fs.readFile(file, "utf8");
    assert.deepEqual(findForbiddenSeedWrites(sql), [], file);
    assert.doesNotMatch(sql.replace(/--[^\n]*/g, " "), /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im, file);
  }
});

test("the CLI golden path works on the real files: reset --yes, migrate, seed", async () => {
  const reset = await runCli("reset", ["--yes"]);
  assert.equal(reset.code, 0, reset.output);
  const migrate = await runCli("migrate");
  assert.equal(migrate.code, 0, migrate.output);
  const seed = await runCli("seed");
  assert.equal(seed.code, 0, seed.output);
  assert.equal(await count("roles"), 3);
  assert.equal(await count("event_types"), 3);
  assert.equal(await count("site_settings"), 1);
  assert.equal(await count("articles"), 1);
  assert.equal(await count("users"), 0);
});
