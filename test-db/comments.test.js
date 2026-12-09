// T-022: day comments (R38–R42). Real app, real glucoscope_test database, synthetic rows.
// Valid days are fixed past dates, so nothing depends on the clock near midnight.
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
const DAY = "2026-01-15";
const day = (u, date = DAY) => `/patients/${u.id}/days/${date}`;
const comment = (u, id, action = "") => `/patients/${u.id}/comments/${id}${action}`;
const rows = async (patientId) =>
  (await q("SELECT id, author_id, body FROM day_comments WHERE patient_id = $1 ORDER BY id", [patientId])).rows;

// A patient with an accepted caregiver, through the real invite flow.
async function pair() {
  const p = await t0.makeUser({ name: "Pat Patient" });
  const c = await t0.makeUser({ name: "Casey Carer" });
  const bp = await signIn(p);
  const bc = await signIn(c);
  await bp.post("/sharing/invites", { email: c.email });
  const { id } = (await q("SELECT id FROM care_links WHERE patient_id = $1", [p.id])).rows[0];
  await bc.post(`/sharing/links/${id}/accept`, {});
  return { p, c, bp, bc, linkId: id };
}

test("AC7 the patient and a caregiver add comments and both see them; a double submit stores one; bad bodies are 422; bad dates 404", async () => {
  const { p, bp, bc } = await pair();
  for (let i = 0; i < 2; i++) {
    const res = await bp.post(`${day(p)}/comments`, { body: "  Pizza\r\nfor dinner  " });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, day(p));
  }
  await bc.post(`${day(p)}/comments`, { body: "Looked high after lunch" });
  assert.deepEqual((await rows(p.id)).map((r) => r.body), ["Pizza\nfor dinner", "Looked high after lunch"]);

  for (const [b, me, other] of [[bp, "You", "Casey Carer"], [bc, "You", "Pat Patient"]]) {
    const page = await b.get(day(p));
    assert.equal(page.status, 200);
    assert.equal(page.headers["cache-control"], "private, no-store");
    assert.match(page.body, /<h1>Comments for Thursday, January 15, 2026<\/h1>/);
    assert.match(page.body, /Pizza\nfor dinner/);
    assert.match(page.body, /Looked high after lunch/);
    assert.match(page.body, new RegExp(`<strong>${me}</strong>`));
    assert.match(page.body, new RegExp(`<strong>${other}</strong>`));
    assert.match(page.body, /Previous day/);
    assert.match(page.body, /Next day/);
  }

  for (const body of ["   ", "x".repeat(1001), "a\0b"]) {
    const res = await bc.post(`${day(p)}/comments`, { body });
    assert.equal(res.status, 422, JSON.stringify(body.slice(0, 5)));
    assert.match(res.body, /Write between 1 and 1000 characters\./);
  }
  assert.match((await bc.post(`${day(p)}/comments`, { body: "y".repeat(1001) })).body, /y{1001}/, "the text is kept");
  assert.equal((await rows(p.id)).length, 2);

  for (const date of ["2999-01-01", "1999-12-31", "2026-02-30", "2026-1-15", "today"]) {
    assert.equal((await bp.get(day(p, date))).status, 404, date);
    assert.equal((await bp.post(`${day(p, date)}/comments`, { body: "x" })).status, 404, date);
  }
  assert.equal((await bp.get(day(p, "2000-01-01"))).status, 200, "the first allowed day");
  assert.doesNotMatch((await bp.get(day(p, "2000-01-01"))).body, /Previous day/);
});

test("AC8 authors edit and delete their own; the patient deletes anyone's; a caregiver can't touch the patient's", async (t) => {
  const { p, bp, bc } = await pair();
  await bp.post(`${day(p)}/comments`, { body: "patient note" });
  await bc.post(`${day(p)}/comments`, { body: "carer note" });
  const [mine, theirs] = await rows(p.id);

  // The caregiver: no edit form, no change, no delete of the patient's comment.
  assert.equal((await bc.get(comment(p, mine.id, "/edit"))).status, 404);
  assert.equal((await bc.post(comment(p, mine.id), { body: "hacked" })).status, 404);
  assert.equal((await bc.post(comment(p, mine.id, "/delete"), {})).status, 303);
  assert.deepEqual((await rows(p.id)).map((r) => r.body), ["patient note", "carer note"]);
  const page = await bc.get(day(p));
  assert.equal((page.body.match(/>Edit</g) ?? []).length, 1, "only their own comment has Edit");

  // The caregiver edits their own; an edit onto their other comment's text is a 422.
  const form = await bc.get(comment(p, theirs.id, "/edit"));
  assert.equal(form.status, 200);
  assert.match(form.body, />carer note<\/textarea>/);
  const saved = await bc.post(comment(p, theirs.id), { body: "carer note, edited" });
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.location, day(p));
  assert.match((await bc.get(day(p))).body, /Comment updated\.[\s\S]*\(edited\)[\s\S]*carer note, edited/);
  await bc.post(`${day(p)}/comments`, { body: "second" });
  const dup = await bc.post(comment(p, theirs.id), { body: "second" });
  assert.equal(dup.status, 422);
  assert.match(dup.body, /You already left this comment on this day\./);

  // The patient deletes the caregiver's comment; a repeat is a quiet 303.
  const del = await bp.post(comment(p, theirs.id, "/delete"), {});
  assert.equal(del.status, 303);
  assert.equal(del.headers.location, day(p));
  assert.match((await bp.get(day(p))).body, /Comment deleted\./);
  await bp.post(comment(p, theirs.id, "/delete"), {});
  assert.doesNotMatch((await bp.get(day(p))).body, /class="flash/);
  assert.deepEqual((await rows(p.id)).map((r) => r.body), ["patient note", "second"]);

  // Malformed ids are 404 with no comment query; another patient's comment id changes nothing.
  const spy = t.mock.method(pg.Pool.prototype, "query");
  const commentQueries = () => spy.mock.calls.filter((call) => String(call.arguments[0]).includes("day_comments")).length;
  for (const bad of ["abc", "0", "01", "1".repeat(19)]) {
    const before = commentQueries();
    assert.equal((await bp.get(comment(p, bad, "/edit"))).status, 404, bad);
    assert.equal((await bp.post(comment(p, bad, "/delete"), {})).status, 404, bad);
    assert.equal(commentQueries(), before);
  }
  const { p: p2, bp: bp2 } = await pair();
  await bp2.post(`${day(p2)}/comments`, { body: "other patient" });
  const otherId = (await rows(p2.id))[0].id;
  assert.equal((await bp.get(comment(p, otherId, "/edit"))).status, 404);
  await bp.post(comment(p, otherId, "/delete"), {});
  assert.equal((await rows(p2.id)).length, 1);
});

test("AC9 after sharing stops, the former caregiver gets 404 on every comment route with no comment query; their comments stay", async (t) => {
  const { p, c, bp, bc, linkId } = await pair();
  await bc.post(`${day(p)}/comments`, { body: "carer note" });
  const [theirs] = await rows(p.id);
  await bp.post(`/sharing/links/${linkId}/revoke`, {});

  const spy = t.mock.method(pg.Pool.prototype, "query");
  const commentQueries = () => spy.mock.calls.filter((call) => String(call.arguments[0]).includes("day_comments")).length;
  const requests = [
    ["GET", day(p)], ["POST", `${day(p)}/comments`], ["GET", comment(p, theirs.id, "/edit")],
    ["POST", comment(p, theirs.id)], ["POST", comment(p, theirs.id, "/delete")],
  ];
  for (const [method, path] of requests) {
    const before = commentQueries();
    const res = method === "GET" ? await bc.get(path) : await bc.post(path, { body: "after revoke" });
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(commentQueries(), before, `no comment query for ${method} ${path}`);
  }
  assert.deepEqual((await rows(p.id)).map((r) => r.body), ["carer note"]);
  assert.match((await bp.get(day(p))).body, /<strong>Casey Carer<\/strong>[\s\S]*carer note/);

  // A deleted author's comment stays with the patient as "Deleted account".
  await q("DELETE FROM users WHERE id = $1", [c.id]);
  assert.equal((await rows(p.id))[0].author_id, null);
  assert.match((await bp.get(day(p))).body, /<strong>Deleted account<\/strong>[\s\S]*carer note/);
});
