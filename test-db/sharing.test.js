// T-022: caregiver invites, status history and caregiver read-only access (R31–R37; I8 widened).
// Real app, real glucoscope_test database, synthetic rows.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { startAuthApp, PASSWORD } from "./helpers/authApp.js";

let t0;
before(async () => { t0 = await startAuthApp(); });
after(async () => { await t0?.close(); });

const q = (sql, params) => t0.client.query(sql, params);
async function signIn(user) {
  const b = t0.newBrowser();
  assert.equal((await b.post("/login", { email: user.email, password: PASSWORD })).status, 303);
  return b;
}
const SENT = /If that email belongs to a Glucoscope account, they&#39;ll see your invite on their Sharing page\./;
const links = async (patientId) => (await q("SELECT id, caregiver_id, status FROM care_links WHERE patient_id = $1 ORDER BY id", [patientId])).rows;
const history = async (linkId) =>
  (await q("SELECT from_status, to_status, changed_by FROM care_link_history WHERE care_link_id = $1 ORDER BY id", [linkId])).rows;
const linkPath = (id, action = "") => `/sharing/links/${id}${action ? `/${action}` : ""}`;

// The patient invites the caregiver and (optionally) the caregiver accepts. Returns the link id.
async function link(patient, caregiver, { accept = true } = {}) {
  await (await signIn(patient)).post("/sharing/invites", { email: caregiver.email });
  const id = (await links(patient.id)).at(-1).id;
  if (accept) await (await signIn(caregiver)).post(linkPath(id, "accept"), {});
  return id;
}
async function addReading(userId, mgdl) {
  await q("INSERT INTO glucose_readings (user_id, reading_time, mgdl, source) VALUES ($1, now() - interval '10 minutes', $2, 'cgm')", [userId, mgdl]);
}
// Counts app queries that mention a table (the test's own client is not a pool, so it is not counted).
function spyOn(t) {
  const spy = t.mock.method(pg.Pool.prototype, "query");
  return (table) => spy.mock.calls.filter((c) => String(c.arguments[0]).includes(table)).length;
}

test("AC1 every invite gets the same reply; only a real, active, other account gets a pending link; names stay hidden", async () => {
  const p = await t0.makeUser({ name: "Pat Patient" });
  const c = await t0.makeUser({ name: "Casey Carer" });
  const disabled = await t0.makeUser({ active: false });
  const b = await signIn(p);
  const replies = [];
  for (const email of [c.email.toUpperCase(), "nobody@example.test", disabled.email, p.email, c.email]) {
    const res = await b.post("/sharing/invites", { email });
    assert.equal(res.status, 303, email);
    assert.equal(res.headers.location, "/sharing");
    const page = await b.get("/sharing");
    assert.match(page.body, SENT);
    replies.push(page.body.match(/<p class="flash[^>]*>[^<]*<\/p>/)[0]);
  }
  assert.equal(new Set(replies).size, 1, "byte-identical flashes");
  const rows = await links(p.id);
  assert.deepEqual(rows.map((r) => [r.caregiver_id, r.status]), [[c.id, "pending"]]);
  assert.deepEqual(await history(rows[0].id), [{ from_status: null, to_status: "pending", changed_by: p.id }]);

  const page = await b.get("/sharing");
  assert.match(page.body, /Waiting for reply/);
  assert.match(page.body, new RegExp(c.email));
  assert.doesNotMatch(page.body, /Casey Carer/, "the invitee's name is hidden until accepted");

  const bad = await b.post("/sharing/invites", { email: "not-an-email" });
  assert.equal(bad.status, 422);
  assert.match(bad.body, /Enter an email address like name@example\.com\./);
  assert.match(bad.body, /value="not-an-email"/);
  assert.equal((await links(p.id)).length, 1);
});

test("AC2 transitions: only the right person, from the right state, with one history row each; everything else is a quiet 303", async () => {
  const p = await t0.makeUser();
  const c = await t0.makeUser();
  const other = await t0.makeUser({ role: "admin" });
  const id = await link(p, c, { accept: false });
  const [bp, bc, bo] = [await signIn(p), await signIn(c), await signIn(other)];

  // Wrong person or wrong state: nothing changes, no flash.
  for (const [b, action] of [[bp, "accept"], [bp, "decline"], [bc, "cancel"], [bo, "accept"], [bo, "cancel"], [bc, "revoke"]]) {
    const res = await b.post(linkPath(id, action), {});
    assert.equal(res.status, 303, action);
    assert.doesNotMatch((await b.get("/sharing")).body, /class="flash/);
  }
  assert.equal((await links(p.id))[0].status, "pending");
  assert.equal((await history(id)).length, 1);

  await bc.post(linkPath(id, "accept"), {});
  assert.match((await bc.get("/sharing")).body, /Invite accepted\./);
  await bc.post(linkPath(id, "accept"), {}); // a repeat
  assert.doesNotMatch((await bc.get("/sharing")).body, /class="flash/);
  assert.equal((await links(p.id))[0].status, "accepted");

  await bo.post(linkPath(id, "revoke"), {}); // a third party
  assert.equal((await links(p.id))[0].status, "accepted");
  await bc.post(linkPath(id, "revoke"), {}); // the caregiver may stop it too
  assert.match((await bc.get("/sharing")).body, /Sharing stopped\./);
  assert.deepEqual((await history(id)).map((h) => [h.from_status, h.to_status, h.changed_by]), [
    [null, "pending", p.id], ["pending", "accepted", c.id], ["accepted", "revoked", c.id],
  ]);

  // decline and cancel, on fresh links
  const d = await link(p, c, { accept: false });
  await bc.post(linkPath(d, "decline"), {});
  assert.match((await bc.get("/sharing")).body, /Invite declined\./);
  const x = await link(p, c, { accept: false });
  await bp.post(linkPath(x, "cancel"), {});
  assert.match((await bp.get("/sharing")).body, /Invite cancelled\./);
  assert.deepEqual((await links(p.id)).map((r) => r.status), ["revoked", "declined", "cancelled"]);

  for (const bad of ["abc", "0", "2147483648", "01"]) assert.equal((await bc.post(`/sharing/links/${bad}/accept`, {})).status, 404, bad);
});

test("AC3 both people see the status and full history; anyone else, admins included, gets 404", async () => {
  const p = await t0.makeUser({ name: "Pat Patient" });
  const c = await t0.makeUser({ name: "Casey Carer" });
  const id = await link(p, c);
  for (const [u, other] of [[p, "Casey Carer"], [c, "Pat Patient"]]) {
    const res = await (await signIn(u)).get(linkPath(id));
    assert.equal(res.status, 200);
    assert.match(res.body, /<dt>Status<\/dt><dd>Sharing<\/dd>/);
    assert.match(res.body, /Invite sent/);
    assert.match(res.body, /Invite accepted/);
    assert.match(res.body, new RegExp(other));
  }
  for (const role of ["user", "admin", "clinician"]) {
    assert.equal((await (await signIn(await t0.makeUser({ role }))).get(linkPath(id))).status, 404, role);
  }
});

test("AC4 an accepted caregiver reads R16 and R18 without owner links; writes, other states, a disabled patient and the reverse direction are 404", async (t) => {
  const p = await t0.makeUser({ name: "Pat Patient" });
  const c = await t0.makeUser({ name: "Casey Carer" });
  await addReading(p.id, 187);
  await addReading(c.id, 287);
  const reading = (await q("INSERT INTO glucose_readings (user_id, reading_time, mgdl, source) VALUES ($1, '2026-01-15T15:30:00Z', 111, 'manual') RETURNING id", [p.id])).rows[0].id;
  const id = await link(p, c);
  const bc = await signIn(c);
  for (const path of [`/patients/${p.id}/dashboard`, `/patients/${p.id}/readings`]) {
    const res = await bc.get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.body, /Viewing Pat Patient's data/);
    assert.doesNotMatch(res.body, /Add a fingerstick|Set up xDrip|Change time zone|>Edit<|Delete…|sharing invite/, path);
  }
  assert.match((await bc.get(`/patients/${p.id}/dashboard`)).body, /187 mg\/dL/);

  const count = spyOn(t);
  const healthQueries = () => count("glucose_readings");
  const base = `/patients/${p.id}/readings`;
  const writes = [
    ["GET", `${base}/new`], ["POST", base, { mgdl: "120", readingTime: "2026-01-15T08:31" }], ["POST", base, { mgdl: "x" }],
    ["GET", `${base}/${reading}/edit`], ["POST", `${base}/${reading}`, { mgdl: "99", readingTime: "2026-01-15T08:30" }],
    ["POST", `${base}/${reading}`, {}], ["POST", `${base}/${reading}/delete`, {}],
  ];
  for (const [method, path, form] of writes) {
    const before = healthQueries();
    const res = method === "GET" ? await bc.get(path) : await bc.post(path, form);
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(healthQueries(), before, `no health query for ${method} ${path}`);
  }
  const manual = (await q("SELECT mgdl FROM glucose_readings WHERE user_id = $1 AND source = 'manual'", [p.id])).rows;
  assert.deepEqual(manual, [{ mgdl: 111 }]);

  // Direction: the patient gets nothing of the caregiver's.
  const bp = await signIn(p);
  for (const path of [`/patients/${c.id}/dashboard`, `/patients/${c.id}/readings`]) {
    const before = healthQueries();
    const res = await bp.get(path);
    assert.equal(res.status, 404, path);
    assert.doesNotMatch(res.body, /<td>287<\/td>|\b287 mg\/dL/); // as the dashboard or readings table prints it
    assert.equal(healthQueries(), before);
  }

  // A disabled patient, then each non-accepted state.
  await q("UPDATE users SET is_active = false WHERE id = $1", [p.id]);
  assert.equal((await bc.get(`/patients/${p.id}/dashboard`)).status, 404, "disabled patient");
  await q("UPDATE users SET is_active = true WHERE id = $1", [p.id]);
  for (const status of ["pending", "declined", "cancelled", "revoked"]) {
    await q("UPDATE care_links SET status = $2 WHERE id = $1", [id, status]);
    for (const path of [`/patients/${p.id}/dashboard`, `/patients/${p.id}/readings`]) {
      const before = healthQueries();
      assert.equal((await bc.get(path)).status, 404, `${status} ${path}`);
      assert.equal(healthQueries(), before);
    }
  }
});

test("AC5 roles grant nothing: a user, admin or clinician with no link of their own gets 404 on a patient who shares with someone else", async (t) => {
  const p = await t0.makeUser();
  await link(p, await t0.makeUser()); // p has an accepted caregiver, so the check must match the viewer, not just any link
  const count = spyOn(t);
  const health = () => count("glucose_readings");
  const comments = () => count("day_comments");
  for (const role of ["user", "admin", "clinician"]) {
    const b = await signIn(await t0.makeUser({ role }));
    for (const path of [`/patients/${p.id}/dashboard`, `/patients/${p.id}/readings`, `/patients/${p.id}/days/2026-01-15`]) {
      const [h, c] = [health(), comments()];
      assert.equal((await b.get(path)).status, 404, `${role} ${path}`);
      assert.equal(health(), h);
      assert.equal(comments(), c);
    }
  }
});

test("AC6 an ended pair can be invited again; deleting either account removes its links and history", async () => {
  const p = await t0.makeUser();
  const c = await t0.makeUser();
  const first = await link(p, c);
  await (await signIn(p)).post(linkPath(first, "revoke"), {});
  const second = await link(p, c, { accept: false });
  assert.notEqual(second, first);
  assert.deepEqual((await links(p.id)).map((r) => r.status), ["revoked", "pending"]);
  assert.equal((await history(first)).length, 3, "the old history is kept");

  await q("DELETE FROM users WHERE id = $1", [c.id]);
  assert.deepEqual(await links(p.id), []);
  assert.equal((await q("SELECT count(*)::int AS n FROM care_link_history WHERE care_link_id = ANY($1)", [[first, second]])).rows[0].n, 0);
});

test("AC10 the header shows Sharing; the dashboard shows Comments for today, and the invite count only on your own", async () => {
  const p = await t0.makeUser();
  const c = await t0.makeUser();
  const third = await t0.makeUser();
  await link(p, c); // c cares for p
  await (await signIn(third)).post("/sharing/invites", { email: p.email }); // p has one pending invite
  const bp = await signIn(p);
  const own = await bp.get(`/patients/${p.id}/dashboard`);
  assert.match(own.body, /<a href="\/sharing">Sharing<\/a>/);
  assert.match(own.body, new RegExp(`<a href="/patients/${p.id}/days/\\d{4}-\\d{2}-\\d{2}">Comments for today</a>`));
  assert.match(own.body, /You have 1 sharing invite\. <a href="\/sharing">Review sharing invites<\/a>/);
  const asCaregiver = await (await signIn(c)).get(`/patients/${p.id}/dashboard`);
  assert.equal(asCaregiver.status, 200);
  assert.doesNotMatch(asCaregiver.body, /sharing invite/);
});
