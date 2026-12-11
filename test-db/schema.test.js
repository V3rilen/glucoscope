// Schema v1 (T-013), tested against the real database/migrations files. Every case uses
// synthetic values: PostgreSQL errors repeat row values, and the dev database may hold real data.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { connectTestDatabase, freshSchema, historyVersions } from "./helpers/testDb.js";
import os from "node:os";
import { applyMigrations } from "../database/lib/migrator.js";

const MIGRATIONS = path.resolve(import.meta.dirname, "../database/migrations");
const TABLES = ["article_likes", "article_recommendations", "article_saves", "articles", "care_link_history", "care_links", "day_comments", "event_types", "events", "glucose_readings", "roles", "schema_migrations", "session", "site_settings", "support_tickets", "ticket_history", "ticket_messages", "users"];
let client;

before(async () => { client = await connectTestDatabase(); });
beforeEach(async () => {
  await client.query("ROLLBACK"); // clears a transaction a failed assertion left open
  await freshSchema(client);
  await applyMigrations(client, MIGRATIONS);
});
after(async () => { await client?.end(); });

// Runs one statement inside a savepoint and returns the SQLSTATE it failed with (null if it succeeded).
// A test must be inside its own BEGIN. With `named`, returns "SQLSTATE constraint" so one CHECK cannot mask another.
async function failure(sql, params = [], named = false) {
  await client.query("SAVEPOINT s");
  try {
    await client.query(sql, params);
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT s");
    return named ? `${err.code} ${err.constraint}` : err.code;
  }
  await client.query("ROLLBACK TO SAVEPOINT s");
  return null;
}

const addRole = async (name = "r") => (await client.query("INSERT INTO roles (name) VALUES ($1) RETURNING id", [name])).rows[0].id;
async function addUser(roleId, email = "a@example.test", cols = {}) {
  const row = { email, password_hash: "x", display_name: "A", role_id: roleId, ...cols };
  const keys = Object.keys(row);
  const sql = `INSERT INTO users (${keys.join(", ")}) VALUES (${keys.map((_, n) => `$${n + 1}`).join(", ")}) RETURNING id`;
  return (await client.query(sql, Object.values(row))).rows[0].id;
}
const failUser = (roleId, cols, named = false) => {
  const keys = Object.keys(cols);
  const sql = `INSERT INTO users (email, password_hash, display_name, role_id, ${keys.join(", ")}) VALUES ('f@example.test', 'x', 'F', $1, ${keys.map((_, n) => `$${n + 2}`).join(", ")})`;
  return failure(sql, [roleId, ...Object.values(cols)], named);
};
const addType = async (name = "Probe") => (await client.query("INSERT INTO event_types (name, unit) VALUES ($1, 'g') RETURNING id", [name])).rows[0].id;

test("AC1 migrations create exactly the seventeen tables (seven in v1, three in T-022, three in T-023, one in T-024, three in T-028), and a rerun applies nothing", async () => {
  const tables = (await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1")).rows.map((r) => r.table_name);
  assert.deepEqual(tables, TABLES);
  assert.deepEqual(await historyVersions(client), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(await applyMigrations(client, MIGRATIONS), [], "nothing pending on the second run");
  const invalid = await client.query("SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relnamespace = 'public'::regnamespace AND NOT i.indisvalid");
  assert.equal(invalid.rowCount, 0);
});

test("AC1 an edited copy of an applied migration is refused", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "glucoscope-schema-"));
  try {
    for (const name of await fs.readdir(MIGRATIONS)) if (name.endsWith(".sql")) await fs.copyFile(path.join(MIGRATIONS, name), path.join(dir, name));
    await fs.appendFile(path.join(dir, "0001_initial_schema.sql"), "\n-- edited\n");
    await assert.rejects(applyMigrations(client, dir), { kind: "refusal", message: /checksum mismatch for 0001_initial_schema\.sql/ });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

const ALL_FKS = `SELECT c.conrelid::regclass::text AS tbl, a.attname AS col, c.conkey[1] AS attnum, c.conrelid AS rel, c.confdeltype AS rule
  FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
  WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace`;
const FK_WITHOUT_INDEX = `SELECT tbl, col FROM (${ALL_FKS}) f
  WHERE NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = f.rel AND i.indisvalid AND i.indpred IS NULL AND i.indkey[0] = f.attnum)`;

test("AC2 every foreign key column leads a valid index, and the check can fail", async () => {
  const all = (await client.query(ALL_FKS)).rows.map((r) => `${r.tbl}.${r.col}`);
  for (const fk of ["users.role_id", "events.event_type_id", "events.user_id", "glucose_readings.user_id"]) assert.ok(all.includes(fk), `${fk} not found among ${all}`);
  assert.deepEqual((await client.query(FK_WITHOUT_INDEX)).rows, []);
  // Self-test: an unindexed foreign key is caught by the same query.
  await client.query("CREATE TABLE probe_fk (id integer PRIMARY KEY, role_id integer REFERENCES roles (id))");
  assert.deepEqual((await client.query(FK_WITHOUT_INDEX)).rows, [{ tbl: "probe_fk", col: "role_id" }]);
  // A partial index cannot serve a cascade delete, so it does not count either.
  await client.query("CREATE INDEX probe_fk_partial ON probe_fk (role_id) WHERE id > 0");
  assert.deepEqual((await client.query(FK_WITHOUT_INDEX)).rows, [{ tbl: "probe_fk", col: "role_id" }]);
});

test("AC3 constraints reject bad rows with the expected SQLSTATE and accept good ones", async () => {
  await client.query("BEGIN");
  const roleId = await addRole();
  assert.equal(await failUser(roleId, { timezone: "Mars/Olympus" }, true), "23514 users_timezone_check");
  await addUser(roleId, "tz@example.test", { timezone: "Europe/Berlin" });
  assert.equal(await failUser(roleId, { target_low: 80 }, true), "23514 users_target_both_or_neither", "one-sided range");
  assert.equal(await failUser(roleId, { target_low: 200, target_high: 100 }, true), "23514 users_target_low_lt_high", "backwards range");
  await addUser(roleId, "range@example.test", { target_low: 70, target_high: 180 });
  assert.equal(await failUser(roleId, { units: "stones" }), "23514");
  assert.equal(await failure("INSERT INTO users (email, password_hash, display_name, role_id) VALUES ('TZ@Example.test', 'x', 'D', $1)", [roleId]), "23505", "email unique ignoring case");
  assert.equal(await failure("INSERT INTO users (email, display_name, role_id) VALUES ('n@example.test', 'N', $1)", [roleId]), "23502", "password_hash has no default");
  assert.equal(await failure("INSERT INTO users (email, password_hash, display_name) VALUES ('n@example.test', 'x', 'N')"), "23502", "role_id has no default");

  const userId = await addUser(roleId, "r@example.test");
  const dup = "INSERT INTO glucose_readings (user_id, reading_time, mgdl, source) VALUES ($1, '2030-01-01T00:00:00Z', $2, $3)";
  await client.query(dup, [userId, 100, "cgm"]);
  assert.equal(await failure(dup, [userId, 101, "cgm"]), "23505", "duplicate CGM reading");
  await client.query(dup, [userId, 100, "manual"]);
  assert.equal(await failure(dup, [userId, 100, "manual"], true), "23505 glucose_readings_manual_unique", "identical fingerstick (T-020)");
  await client.query(dup, [userId, 101, "manual"]);
  assert.equal(await failure(dup, [userId, 19, "manual"]), "23514");
  assert.equal(await failure(dup, [userId, 601, "manual"]), "23514");
  assert.equal(await failure(dup, [userId, 100, "pump"]), "23514");
  const ingest = "INSERT INTO glucose_readings (user_id, reading_time, mgdl, source) VALUES ($1, $2, 120, 'cgm') ON CONFLICT (user_id, reading_time) WHERE source = 'cgm' DO NOTHING";
  assert.equal((await client.query(ingest, [userId, "2030-01-01T00:00:00Z"])).rowCount, 0);
  assert.equal((await client.query(ingest, [userId, "2030-01-01T00:05:00Z"])).rowCount, 1);

  const typeId = await addType("Probe");
  assert.equal(await failure("INSERT INTO event_types (name, unit) VALUES ('probe', 'g')"), "23505", "type names unique ignoring case");
  assert.equal(await failure("INSERT INTO events (user_id, event_type_id, event_time, amount) VALUES ($1, $2, now(), 0)", [userId, typeId]), "23514");
  await client.query("INSERT INTO events (user_id, event_type_id, event_time, amount) VALUES ($1, $2, now(), 4.5)", [userId, typeId]);

  assert.equal(await failure("INSERT INTO site_settings (id) VALUES (2)"), "23514");
  await client.query("INSERT INTO site_settings (id) VALUES (1)");
  assert.equal(await failure("INSERT INTO site_settings (id) VALUES (1)"), "23505");
  assert.equal(await failure("UPDATE site_settings SET default_target_low = 190", [], true), "23514 site_settings_target_low_lt_high");
  assert.equal(await failure("UPDATE site_settings SET urgent_low = 70", [], true), "23514 site_settings_urgent_low_lt_target_low");
  assert.equal(await failure("UPDATE site_settings SET urgent_high = 180", [], true), "23514 site_settings_target_high_lt_urgent_high");
  await client.query("ROLLBACK");
});

test("AC3 bounds accept their edge values and reject one past them", async () => {
  await client.query("BEGIN");
  const roleId = await addRole();
  const userId = await addUser(roleId);
  const reading = (mgdl, offset) => failure("INSERT INTO glucose_readings (user_id, reading_time, mgdl, source) VALUES ($1, now() + ($2 || ' seconds')::interval, $3, 'manual')", [userId, String(offset), mgdl]);
  assert.equal(await reading(20, 1), null);
  assert.equal(await reading(600, 2), null);
  assert.equal(await reading(19, 3), "23514");
  assert.equal(await reading(601, 4), "23514");
  assert.equal(await failUser(roleId, { target_low: 40, target_high: 41 }), null);
  assert.equal(await failUser(roleId, { target_low: 39, target_high: 100 }), "23514");
  assert.equal(await failUser(roleId, { target_low: 100, target_high: 400 }), null);
  assert.equal(await failUser(roleId, { target_low: 100, target_high: 401 }), "23514");
  assert.equal(await failUser(roleId, { target_low: 300, target_high: 301 }), null);
  assert.equal(await failUser(roleId, { target_low: 301, target_high: 400 }), "23514");
  assert.equal(await failure("INSERT INTO users (email, password_hash, display_name, role_id) VALUES ('dn@example.test', 'x', $1, $2)", ["x".repeat(100), roleId]), null);
  assert.equal(await failure("INSERT INTO users (email, password_hash, display_name, role_id) VALUES ('dn@example.test', 'x', $1, $2)", ["x".repeat(101), roleId]), "23514");
  assert.equal(await failure("INSERT INTO users (email, password_hash, display_name, role_id) VALUES ('dn@example.test', 'x', $1, $2)", ["", roleId]), "23514");
  assert.equal(await failure("INSERT INTO users (email, password_hash, display_name, role_id) VALUES ($1, 'x', 'E', $2)", ["a@" + "x".repeat(253), roleId]), "23514", "email over 254");
  const note = (n) => failure("INSERT INTO glucose_readings (user_id, reading_time, mgdl, source, notes) VALUES ($1, now() + interval '1 hour', 100, 'manual', $2)", [userId, "n".repeat(n)]);
  assert.equal(await note(500), null);
  assert.equal(await note(501), "23514");
  const text = (col, n) => failure(`INSERT INTO glucose_readings (user_id, reading_time, mgdl, source, ${col}) VALUES ($1, now() + interval '2 hours', 100, 'manual', $2)`, [userId, "d".repeat(n)]);
  assert.equal(await text("direction", 32), null);
  assert.equal(await text("direction", 33), "23514");
  assert.equal(await text("device", 100), null);
  assert.equal(await text("device", 101), "23514");
  await client.query("ROLLBACK");
});

test("AC4 every foreign key has the reviewed ON DELETE rule, and deletes behave", async () => {
  const rules = (await client.query(`SELECT tbl || '.' || col || '=' || rule::text AS rule FROM (${ALL_FKS}) f ORDER BY 1`)).rows.map((r) => r.rule);
  // r = restrict, c = cascade, n = set null
  assert.deepEqual(rules, [
    "article_likes.article_id=c", "article_likes.user_id=c",
    "article_recommendations.article_id=c", "article_recommendations.clinician_id=n", "article_recommendations.patient_id=c",
    "article_saves.article_id=c", "article_saves.user_id=c",
    "articles.author_id=n",
    "care_link_history.care_link_id=c", "care_link_history.changed_by=n", "care_links.caregiver_id=c", "care_links.patient_id=c",
    "day_comments.author_id=n", "day_comments.patient_id=c",
    "events.event_type_id=r", "events.user_id=c", "glucose_readings.user_id=c",
    "support_tickets.user_id=c", "ticket_history.changed_by=n", "ticket_history.ticket_id=c", "ticket_messages.author_id=n", "ticket_messages.ticket_id=c",
    "users.role_id=r",
  ]);

  await client.query("BEGIN");
  const roleId = await addRole();
  const userId = await addUser(roleId);
  const typeId = await addType();
  await client.query("INSERT INTO glucose_readings (user_id, reading_time, mgdl, source) VALUES ($1, now(), 100, 'cgm')", [userId]);
  await client.query("INSERT INTO events (user_id, event_type_id, event_time, amount) VALUES ($1, $2, now(), 10)", [userId, typeId]);
  assert.equal(await failure("DELETE FROM roles WHERE id = $1", [roleId]), "23503");
  assert.equal(await failure("DELETE FROM event_types WHERE id = $1", [typeId]), "23503");
  await client.query("DELETE FROM users WHERE id = $1", [userId]);
  assert.equal((await client.query("SELECT (SELECT count(*) FROM glucose_readings) + (SELECT count(*) FROM events) AS n")).rows[0].n, "0");
  await client.query("DELETE FROM event_types WHERE id = $1", [typeId]);
  await client.query("ROLLBACK");
});

test("AC5 the updated_at trigger moves updated_at on every table that has the column", async () => {
  const withColumn = (await client.query("SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'updated_at' ORDER BY 1")).rows.map((r) => r.table_name);
  assert.deepEqual(withColumn, ["articles", "care_links", "day_comments", "events", "site_settings", "support_tickets", "users"]);
  const roleId = await addRole();
  const userId = await addUser(roleId);
  const typeId = await addType();
  await client.query("INSERT INTO events (user_id, event_type_id, event_time, amount) VALUES ($1, $2, now(), 10)", [userId, typeId]);
  await client.query("INSERT INTO site_settings (id) VALUES (1)");
  for (const [table, set] of [["users", "display_name = 'B'"], ["events", "amount = 11"], ["site_settings", "registration_open = false"]]) {
    // The trigger overwrites a hand-set updated_at on every UPDATE, so this first UPDATE leaves now();
    // without the trigger it would stay at 2000 and the second assertion below fails.
    await client.query(`UPDATE ${table} SET updated_at = '2000-01-01T00:00:00Z'`);
    await client.query(`UPDATE ${table} SET ${set}`);
    const moved = await client.query(`SELECT updated_at > '2000-01-01T00:00:00Z' AS moved FROM ${table}`);
    assert.equal(moved.rows[0].moved, true, table);
  }
});

test("AC6 times are timestamptz, the only secret column is users.upload_secret_hash, and session has its key and index", async () => {
  const naive = (await client.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'timestamp without time zone' ORDER BY 1, 2")).rows;
  assert.deepEqual(naive, [{ table_name: "session", column_name: "expire" }]);
  const secrets = await client.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND (column_name ILIKE '%secret%' OR column_name ILIKE '%api_key%' OR column_name ILIKE '%token%')");
  assert.deepEqual(secrets.rows, [{ table_name: "users", column_name: "upload_secret_hash" }]);
  const columns = (await client.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'session' ORDER BY 1")).rows.map((r) => r.column_name);
  assert.deepEqual(columns, ["expire", "sess", "sid"]);
  const pk = await client.query("SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0] WHERE i.indrelid = 'public.session'::regclass AND i.indisprimary");
  assert.deepEqual(pk.rows, [{ attname: "sid" }]);
  const idx = await client.query("SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'session' AND indexname = 'IDX_session_expire'");
  assert.equal(idx.rowCount, 1);
});

// Scoped to the reviewed files: a later migration may legitimately need an extension (T-013 hand-off list).
test("AC6 migrations 0001 to 0003 carry no transaction control, grants, role or extension DDL", async () => {
  for (const name of ["0001_initial_schema.sql", "0002_session_table.sql", "0003_upload_secret.sql"]) {
    const sql = (await fs.readFile(path.join(MIGRATIONS, name), "utf8")).replace(/--[^\n]*/g, " ");
    assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\s*;|\b(GRANT|REVOKE|CONCURRENTLY|CREATE\s+(ROLE|EXTENSION))\b|OWNER\s+TO/im, name);
  }
});

test("T-018 upload_secret_hash: hex-64 CHECK and a partial unique index", async () => {
  await client.query("BEGIN");
  const roleId = await addRole();
  const good = "a".repeat(64);
  assert.equal(await failUser(roleId, { upload_secret_hash: "A".repeat(64) }, true), "23514 users_upload_secret_hash_format");
  assert.equal(await failUser(roleId, { upload_secret_hash: "a".repeat(63) }, true), "23514 users_upload_secret_hash_format");
  await addUser(roleId, "s1@example.test", { upload_secret_hash: good });
  await addUser(roleId, "s2@example.test"); // NULLs never clash
  await addUser(roleId, "s3@example.test");
  assert.equal(await failUser(roleId, { upload_secret_hash: good }, true), "23505 users_upload_secret_hash_key");
  const idx = await client.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'users_upload_secret_hash_key'");
  assert.match(idx.rows[0].indexdef, /UNIQUE INDEX .* WHERE \(upload_secret_hash IS NOT NULL\)/);
  await client.query("ROLLBACK");
});

test("T-022 care_links: one open link per pair (re-invite after it ends), no self link, named status checks; T-025 invited_by", async () => {
  await client.query("BEGIN");
  const roleId = await addRole();
  const p = await addUser(roleId, "p@example.test");
  const c = await addUser(roleId, "c@example.test");
  const link = (status) => failure("INSERT INTO care_links (patient_id, caregiver_id, status) VALUES ($1, $2, $3)", [p, c, status], true);
  // failure() rolls back even a successful statement, so the rows that must stay are inserted directly.
  const insert = (status) => client.query("INSERT INTO care_links (patient_id, caregiver_id, status) VALUES ($1, $2, $3)", [p, c, status]);
  await insert("pending");
  assert.equal(await link("pending"), "23505 care_links_open_unique");
  assert.equal(await link("accepted"), "23505 care_links_open_unique");
  await client.query("UPDATE care_links SET status = 'declined'");
  await insert("pending"); // an ended pair can be invited again
  assert.equal(await link("nope"), "23514 care_links_status_check");
  assert.equal(await failure("INSERT INTO care_links (patient_id, caregiver_id, status) VALUES ($1, $1, 'pending')", [p], true), "23514 care_links_not_self");
  // T-025: who sent it; a row that doesn't name it is a patient's invite (every row before 0010 was).
  assert.deepEqual((await client.query("SELECT DISTINCT invited_by FROM care_links")).rows, [{ invited_by: "patient" }]);
  assert.equal(await failure("INSERT INTO care_links (patient_id, caregiver_id, status, invited_by) VALUES ($2, $1, 'pending', 'admin')", [p, c], true), "23514 care_links_invited_by_check");
  const id = (await client.query("SELECT id FROM care_links LIMIT 1")).rows[0].id;
  assert.equal(await failure("INSERT INTO care_link_history (care_link_id, to_status) VALUES ($1, 'nope')", [id], true), "23514 care_link_history_to_status_check");
  // The trigger keeps updated_at on care_links too.
  await client.query("UPDATE care_links SET updated_at = '2000-01-01T00:00:00Z'");
  await client.query("UPDATE care_links SET status = status");
  assert.equal((await client.query("SELECT bool_and(updated_at > '2000-01-01T00:00:00Z') AS moved FROM care_links")).rows[0].moved, true);
  await client.query("ROLLBACK");
});

test("T-022 day_comments: body length 1-1000 and one row per author, day and text", async () => {
  await client.query("BEGIN");
  const roleId = await addRole();
  const p = await addUser(roleId, "p@example.test");
  const add = (body, date = "2026-01-15") => failure("INSERT INTO day_comments (patient_id, author_id, comment_date, body) VALUES ($1, $1, $2, $3)", [p, date, body], true);
  assert.equal(await add(""), "23514 day_comments_body_length");
  assert.equal(await add("x".repeat(1001)), "23514 day_comments_body_length");
  assert.equal(await add("x".repeat(1000)), null);
  await client.query("INSERT INTO day_comments (patient_id, author_id, comment_date, body) VALUES ($1, $1, '2026-01-15', $2)", [p, "x".repeat(1000)]);
  assert.equal(await add("x".repeat(1000)), "23505 day_comments_once");
  assert.equal(await add("x".repeat(1000), "2026-01-16"), null, "the same text on another day is fine");
  await client.query("ROLLBACK");
});

test("T-023 articles: slug, title, body and status checks; one save and one like per user and article; trigger", async () => {
  await client.query("BEGIN");
  const roleId = await addRole();
  const u = await addUser(roleId, "u@example.test");
  const add = (slug, { title = "T", body = "B", status = "draft" } = {}) =>
    failure("INSERT INTO articles (author_id, title, slug, body, status) VALUES ($1, $2, $3, $4, $5)", [u, title, slug, body, status], true);
  for (const bad of ["", "Upper", "a--b", "-a", "a-", "a b", "a".repeat(81)]) assert.equal(await add(bad), "23514 articles_slug_format", bad);
  assert.equal(await add("a".repeat(80)), null);
  assert.equal(await add("ok", { title: "" }), "23514 articles_title_length");
  assert.equal(await add("ok", { title: "t".repeat(151) }), "23514 articles_title_length");
  assert.equal(await add("ok", { title: "t".repeat(150) }), null);
  assert.equal(await add("ok", { body: "" }), "23514 articles_body_length");
  assert.equal(await add("ok", { body: "b".repeat(20001) }), "23514 articles_body_length");
  assert.equal(await add("ok", { body: "b".repeat(20000) }), null);
  assert.equal(await add("ok", { status: "nope" }), "23514 articles_status_check");
  const id = (await client.query("INSERT INTO articles (author_id, title, slug, body) VALUES ($1, 'T', 'taken', 'B') RETURNING id", [u])).rows[0].id;
  assert.equal(await add("taken"), "23505 articles_slug_key");
  for (const table of ["article_saves", "article_likes"]) {
    await client.query(`INSERT INTO ${table} (user_id, article_id) VALUES ($1, $2)`, [u, id]);
    assert.equal(await failure(`INSERT INTO ${table} (user_id, article_id) VALUES ($1, $2)`, [u, id], true), `23505 ${table}_pkey`);
  }
  await client.query("UPDATE articles SET updated_at = '2000-01-01T00:00:00Z'");
  await client.query("UPDATE articles SET title = 'T2'");
  assert.equal((await client.query("SELECT updated_at > '2000-01-01T00:00:00Z' AS moved FROM articles")).rows[0].moved, true);
  // Deleting the author keeps the article (SET NULL) and removes their saves and likes (CASCADE).
  await client.query("DELETE FROM users WHERE id = $1", [u]);
  assert.deepEqual((await client.query("SELECT author_id FROM articles")).rows, [{ author_id: null }]);
  assert.equal((await client.query("SELECT (SELECT count(*) FROM article_saves) + (SELECT count(*) FROM article_likes) AS n")).rows[0].n, "0");
  // T-024: one recommendation per patient and article.
  const p2 = await addUser(roleId);
  await client.query("INSERT INTO article_recommendations (patient_id, article_id) VALUES ($1, $2)", [p2, id]);
  assert.equal(await failure("INSERT INTO article_recommendations (patient_id, article_id) VALUES ($1, $2)", [p2, id], true), "23505 article_recommendations_pkey");
  await client.query("ROLLBACK");
});

test("T-028 support tickets: checks, double-submit guards, and deletes (filer cascades, admin set null)", async () => {
  await client.query("BEGIN");
  const roleId = await addRole();
  const u = await addUser(roleId, "u@example.test");
  const admin = await addUser(roleId, "admin@example.test");
  const ticket = (subject, { category = "bug", status = "open" } = {}) =>
    failure("INSERT INTO support_tickets (user_id, category, subject, status) VALUES ($1, $2, $3, $4)", [u, category, subject, status], true);
  assert.equal(await ticket(""), "23514 support_tickets_subject_length");
  assert.equal(await ticket("s".repeat(151)), "23514 support_tickets_subject_length");
  assert.equal(await ticket("ok", { category: "nope" }), "23514 support_tickets_category_check");
  assert.equal(await ticket("ok", { status: "assigned" }), "23514 support_tickets_status_check");
  const id = (await client.query("INSERT INTO support_tickets (user_id, category, subject) VALUES ($1, 'bug', 'Same') RETURNING id", [u])).rows[0].id;
  assert.equal(await ticket("Same"), "23505 support_tickets_active_once");
  assert.equal(await ticket("Same", { category: "help" }), null, "another category is another ticket");
  await client.query("UPDATE support_tickets SET status = 'in_progress' WHERE id = $1", [id]);
  assert.equal(await ticket("Same"), "23505 support_tickets_active_once", "in progress is still active");
  await client.query("UPDATE support_tickets SET status = 'completed' WHERE id = $1", [id]);
  assert.equal(await ticket("Same"), null, "a closed ticket frees the key");

  const msg = (author, body) => failure("INSERT INTO ticket_messages (ticket_id, author_id, body) VALUES ($1, $2, $3)", [id, author, body], true);
  assert.equal(await msg(u, ""), "23514 ticket_messages_body_length");
  assert.equal(await msg(u, "m".repeat(5001)), "23514 ticket_messages_body_length");
  await client.query("INSERT INTO ticket_messages (ticket_id, author_id, body) VALUES ($1, $2, $4), ($1, $3, $4), ($1, $3, 'again')", [id, u, admin, "m".repeat(5000)]);
  assert.equal(await msg(admin, "m".repeat(5000)), "23505 ticket_messages_once");
  assert.equal(await failure("INSERT INTO ticket_history (ticket_id, to_status) VALUES ($1, 'assigned')", [id], true), "23514 ticket_history_to_status_check");
  await client.query("INSERT INTO ticket_history (ticket_id, from_status, to_status, changed_by) VALUES ($1, NULL, 'open', $2), ($1, 'open', 'in_progress', $3)", [id, u, admin]);

  // Deleting the admin keeps their replies and history rows (SET NULL); deleting the filer removes everything.
  await client.query("DELETE FROM users WHERE id = $1", [admin]);
  assert.equal((await client.query("SELECT count(*)::int AS n FROM ticket_messages WHERE author_id IS NULL")).rows[0].n, 2);
  assert.equal((await client.query("SELECT count(*)::int AS n FROM ticket_history WHERE changed_by IS NULL")).rows[0].n, 1);
  await client.query("DELETE FROM users WHERE id = $1", [u]);
  assert.equal((await client.query("SELECT (SELECT count(*) FROM support_tickets) + (SELECT count(*) FROM ticket_messages) + (SELECT count(*) FROM ticket_history) AS n")).rows[0].n, "0");
  await client.query("ROLLBACK");
});
