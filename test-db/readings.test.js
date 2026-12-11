// T-020: fingerstick (manual) readings, R18–R23. Real app, real glucoscope_test database, synthetic rows.
// Entered times are fixed past instants; new accounts default to America/Denver (migration 0004).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { startAuthApp, PASSWORD } from "./helpers/authApp.js";
import { toLocalInput } from "../src/lib/time.js";

let t0;
before(async () => { t0 = await startAuthApp(); });
after(async () => { await t0?.close(); });

const q = (sql, params) => t0.client.query(sql, params);
async function signIn(user) {
  const b = t0.newBrowser();
  assert.equal((await b.post("/login", { email: user.email, password: PASSWORD })).status, 303);
  return b;
}
const list = (u) => `/patients/${u.id}/readings`;
const manualRows = async (userId) =>
  (await q("SELECT id, reading_time, mgdl, notes FROM glucose_readings WHERE user_id = $1 AND source = 'manual' ORDER BY id", [userId])).rows;
async function addRow(userId, source, time, mgdl, notes = null) {
  const { rows } = await q("INSERT INTO glucose_readings (user_id, reading_time, mgdl, source, notes) VALUES ($1, $2, $3, $4, $5) RETURNING id", [userId, time, mgdl, source, notes]);
  return rows[0].id;
}
// Intl puts a narrow no-break space before AM/PM.
const WHEN = /Jan 15(, 2026)?, 8:30[\s ]AM/;
const VALID = { mgdl: "112", readingTime: "2026-01-15T08:30", notes: "before\r\nbreakfast" };

test("AC1 a valid fingerstick is stored in the patient's zone; a double submit stores one row", async () => {
  const u = await t0.makeUser();
  const b = await signIn(u);
  const form = await b.get(`${list(u)}/new`);
  assert.equal(form.status, 200);
  assert.match(form.body, /<h1>Add a fingerstick<\/h1>/);
  assert.equal(form.headers["cache-control"], "private, no-store");
  assert.match(form.body, /name="readingTime" type="datetime-local" required value="\d{4}-\d{2}-\d{2}T\d{2}:\d{2}"/);

  for (let i = 0; i < 2; i++) {
    const res = await b.post(list(u), VALID);
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, list(u));
    const page = await b.get(list(u));
    assert.match(page.body, /Fingerstick saved\./);
    assert.match(page.body, WHEN);
    assert.equal(page.headers["cache-control"], "private, no-store");
  }
  const rows = await manualRows(u.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reading_time.toISOString(), "2026-01-15T15:30:00.000Z");
  assert.equal(rows[0].mgdl, 112);
  assert.equal(rows[0].notes, "before\nbreakfast");

  await b.post(list(u), { mgdl: "118", readingTime: "2026-01-15T08:30", notes: "   " });
  const retest = (await manualRows(u.id))[1];
  assert.equal(retest.mgdl, 118, "a re-test in the same minute with another value is kept");
  assert.equal(retest.notes, null, "blank notes are stored as NULL");
});

test("AC2 invalid input is a 422 with the copy, the values kept, nothing stored", async () => {
  const u = await t0.makeUser();
  const b = await signIn(u);
  const future = toLocalInput(new Date(Date.now() + 24 * 3600000), "America/Denver");
  const cases = [
    [{ ...VALID, mgdl: "19" }, /Enter a whole number from 20 to 600\./],
    [{ ...VALID, mgdl: "601" }, /Enter a whole number from 20 to 600\./],
    [{ ...VALID, mgdl: "12.5" }, /Enter a whole number from 20 to 600\./],
    [{ ...VALID, mgdl: "abc" }, /Enter a whole number from 20 to 600\./],
    [{ readingTime: VALID.readingTime }, /Enter a whole number from 20 to 600\./],
    [{ ...VALID, readingTime: "15/01/2026" }, /It can&#39;t be in the future\./],
    [{ ...VALID, readingTime: "2026-02-30T08:00" }, /It can&#39;t be in the future\./],
    [{ ...VALID, readingTime: future }, /It can&#39;t be in the future\./],
    [{ ...VALID, readingTime: "1999-12-30T12:00" }, /It can&#39;t be in the future\./],
    [{ ...VALID, notes: "n".repeat(501) }, /Keep notes to 500 characters or fewer\./],
    [[["mgdl", "100"], ["mgdl", "120"], ["readingTime", VALID.readingTime]], /Enter a whole number from 20 to 600\./],
  ];
  for (const [form, copy] of cases) {
    const res = await b.post(list(u), form);
    assert.equal(res.status, 422, JSON.stringify(form).slice(0, 80));
    assert.match(res.body, copy);
    assert.match(res.body, /<title>Error: Add a fingerstick/);
    assert.match(res.body, /aria-invalid="true"/);
  }
  const kept = await b.post(list(u), { ...VALID, mgdl: "601", notes: "<b>kept</b>" });
  assert.match(kept.body, /value="601"/);
  assert.match(kept.body, /&lt;b&gt;kept&lt;\/b&gt;<\/textarea>/);
  assert.equal((await manualRows(u.id)).length, 0);
});

test("AC3 the list is newest first, CGM-free, 25 a page", async () => {
  const u = await t0.makeUser();
  const start = Date.UTC(2026, 0, 1, 12);
  for (let i = 0; i < 26; i++) await addRow(u.id, "manual", new Date(start + i * 3600000), 100 + i);
  await addRow(u.id, "cgm", new Date(start + 30 * 3600000), 333);
  const b = await signIn(u);
  const edits = (body) => (body.match(/\/edit"/g) ?? []).length;

  const one = (await b.get(list(u))).body;
  assert.equal(edits(one), 25);
  assert.doesNotMatch(one, /<td>333<\/td>/); // as the table prints it; a bare /333/ can match a reading id in the links
  assert.ok(one.indexOf("<td>125</td>") < one.indexOf("<td>124</td>"), "newest first");
  assert.doesNotMatch(one, /<td>100<\/td>/);
  assert.match(one, /<a href="\/patients\/\d+\/readings\?page=2">Next<\/a>/);

  const two = (await b.get(`${list(u)}?page=2`)).body;
  assert.equal(edits(two), 1);
  assert.match(two, /<td>100<\/td>/);
  assert.match(two, /Previous/);
  assert.doesNotMatch(two, />Next</);

  assert.equal(edits((await b.get(`${list(u)}?page=abc`)).body), 25);
  assert.match((await b.get(`${list(u)}?page=99`)).body, /No fingerstick readings on this page\./);
});

test("AC4 edit: prefilled in the zone; updates; CGM, others' and malformed ids are 404; a clash is a 422", async () => {
  const u = await t0.makeUser();
  const other = await t0.makeUser();
  const mine = await addRow(u.id, "manual", "2026-01-15T15:30:00Z", 112, "note");
  const twin = await addRow(u.id, "manual", "2026-01-16T15:30:00Z", 140);
  const cgm = await addRow(u.id, "cgm", "2026-01-15T15:30:00Z", 150);
  const theirs = await addRow(other.id, "manual", "2026-01-15T15:30:00Z", 99);
  const b = await signIn(u);

  const editPage = await b.get(`${list(u)}/${mine}/edit`);
  assert.equal(editPage.headers["cache-control"], "private, no-store");
  const form = editPage.body;
  assert.match(form, /<h1>Edit fingerstick<\/h1>/);
  assert.match(form, /value="112"/);
  assert.match(form, /value="2026-01-15T08:30"/);
  assert.match(form, />note<\/textarea>/);

  const res = await b.post(`${list(u)}/${mine}`, { mgdl: "120", readingTime: "2026-01-15T09:00", notes: "" });
  assert.equal(res.status, 303);
  assert.match((await b.get(list(u))).body, /Fingerstick updated\./);
  const row = (await manualRows(u.id)).find((r) => r.id === mine);
  assert.equal(row.mgdl, 120);
  assert.equal(row.reading_time.toISOString(), "2026-01-15T16:00:00.000Z");
  assert.equal(row.notes, null);

  for (const id of [cgm, theirs, "abc", "0", "1234567890123456789"]) {
    assert.equal((await b.get(`${list(u)}/${id}/edit`)).status, 404, `edit ${id}`);
    assert.equal((await b.post(`${list(u)}/${id}`, VALID)).status, 404, `update ${id}`);
  }
  assert.equal((await q("SELECT mgdl FROM glucose_readings WHERE id = $1", [cgm])).rows[0].mgdl, 150, "CGM row unchanged");
  assert.equal((await q("SELECT mgdl FROM glucose_readings WHERE id = $1", [theirs])).rows[0].mgdl, 99, "other patient's row unchanged");

  const clash = await b.post(`${list(u)}/${twin}`, { mgdl: "120", readingTime: "2026-01-15T09:00" });
  assert.equal(clash.status, 422);
  assert.match(clash.body, /You already have a fingerstick with this time and value\./);
  const after = await manualRows(u.id);
  assert.equal(after.find((r) => r.id === twin).mgdl, 140);
  assert.equal(after.find((r) => r.id === mine).mgdl, 120);
});

test("AC5 delete removes the row once; repeats, CGM and others' readings change nothing", async () => {
  const u = await t0.makeUser();
  const other = await t0.makeUser();
  const mine = await addRow(u.id, "manual", "2026-01-15T15:30:00Z", 112);
  const cgm = await addRow(u.id, "cgm", "2026-01-15T15:30:00Z", 150);
  const theirs = await addRow(other.id, "manual", "2026-01-15T15:30:00Z", 99);
  const b = await signIn(u);

  const page = (await b.get(list(u))).body;
  assert.match(page, /<summary>Delete…<\/summary>/);
  assert.match(page, /Delete this reading\? This can't be undone\./);

  const res = await b.post(`${list(u)}/${mine}/delete`, {});
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, list(u));
  assert.match((await b.get(list(u))).body, /Fingerstick deleted\./);
  assert.equal((await manualRows(u.id)).length, 0);

  for (const id of [mine, cgm, theirs]) {
    assert.equal((await b.post(`${list(u)}/${id}/delete`, {})).status, 303);
    assert.doesNotMatch((await b.get(list(u))).body, /Fingerstick deleted\./, `no flash for ${id}`);
  }
  assert.equal((await q("SELECT count(*)::int AS n FROM glucose_readings WHERE id = ANY($1)", [[cgm, theirs]])).rows[0].n, 2);
});

test("AC6 (I8) another patient's id on every route is 404 with no health-data query, for a user and an admin", async (t) => {
  const owner = await t0.makeUser();
  const reading = await addRow(owner.id, "manual", "2026-01-15T15:30:00Z", 287);
  const viewers = [await t0.makeUser(), await t0.makeUser({ role: "admin" })];
  const spy = t.mock.method(pg.Pool.prototype, "query");
  const healthQueries = () => spy.mock.calls.filter((c) => String(c.arguments[0]).includes("glucose_readings")).length;
  const base = list(owner);
  for (const v of viewers) {
    const b = await signIn(v);
    const requests = [
      ["GET", base], ["GET", `${base}/new`], ["POST", base], ["GET", `${base}/${reading}/edit`],
      ["POST", `${base}/${reading}`], ["POST", `${base}/${reading}/delete`],
      ["GET", `/patients/${v.id}/readings/abc/edit`], ["POST", `/patients/${v.id}/readings/0/delete`],
    ];
    for (const [method, p] of requests) {
      const before = healthQueries();
      const res = method === "GET" ? await b.get(p) : await b.post(p, VALID);
      assert.equal(res.status, 404, `${method} ${p}`);
      assert.doesNotMatch(res.body, /<td>287<\/td>|value="287"|\b287 mg\/dL/); // as a page prints it; ids in the URL can't match
      assert.equal(healthQueries(), before, `no health query for ${method} ${p}`);
    }
  }
  assert.equal((await manualRows(owner.id)).length, 1);
  assert.equal((await manualRows(owner.id))[0].mgdl, 287);
  // Control: the spy does see the owner's list query.
  const before = healthQueries();
  assert.equal((await (await signIn(owner)).get(base)).status, 200);
  assert.ok(healthQueries() > before);
});
