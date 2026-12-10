// T-024: clinician article recommendations, R52–R54 and the R44 picker. Real app, glucoscope_test, synthetic rows.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startAuthApp, PASSWORD } from "./helpers/authApp.js";

let t0;
before(async () => { t0 = await startAuthApp(); });
after(async () => { await t0?.close(); });

const q = (sql, params) => t0.client.query(sql, params);
let n = 0;

async function signIn(user) {
  const b = t0.newBrowser();
  assert.equal((await b.post("/login", { email: user.email, password: PASSWORD })).status, 303);
  return b;
}
async function addArticle({ status = "published", title = `Rec article ${++n}` } = {}) {
  const slug = `rec-article-${++n}`;
  const { rows } = await q("INSERT INTO articles (title, slug, body, status) VALUES ($1, $2, 'Body', $3) RETURNING id", [title, slug, status]);
  return { id: rows[0].id, slug, title };
}
// A care link straight in the database (T-022's flow is tested in sharing.test.js).
const link = (patient, caregiver, status = "accepted") =>
  q("INSERT INTO care_links (patient_id, caregiver_id, status) VALUES ($1, $2, $3)", [patient.id, caregiver.id, status]);
const recs = async (articleId) =>
  (await q("SELECT patient_id, clinician_id FROM article_recommendations WHERE article_id = $1 ORDER BY patient_id", [articleId])).rows;
const option = (user) => new RegExp(`<option value="${user.id}"(?: disabled)?>`);
const disabledOption = (user) => new RegExp(`<option value="${user.id}" disabled>[^<]* — already recommended</option>`);
const enabledOption = (user) => new RegExp(`<option value="${user.id}">`);
const NOTHING = /Nothing changed\. That patient may already have this article, or isn&#39;t sharing with you now\. Check the Sharing page/;

test("AC1 a linked clinician recommends once; a second clinician sees it as already recommended; Remove allows it again", async () => {
  const a = await addArticle({ title: "Carb counting basics" });
  const pat = await t0.makeUser({ name: "Pat Patient" });
  const c1 = await t0.makeUser({ role: "clinician", name: "Dr One" });
  const c2 = await t0.makeUser({ role: "clinician", name: "Dr Two" });
  const other = await t0.makeUser({ name: "Other Patient" });
  for (const c of [c1, c2]) { await link(pat, c); await link(other, c); }
  const b1 = await signIn(c1);
  const b2 = await signIn(c2);

  const page = await b1.get(`/articles/${a.slug}`);
  assert.match(page.body, /<h2 id="recommend-heading">Recommend to a patient<\/h2>/);
  assert.match(page.body, /<option value="">Choose a patient<\/option>/);
  assert.match(page.body, new RegExp(`<option value="${pat.id}">Pat Patient \\(${pat.email}\\)</option>`));

  const res = await b1.post(`/articles/${a.id}/recommend`, { patientId: String(pat.id) });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, `/articles/${a.slug}`);
  assert.deepEqual(await recs(a.id), [{ patient_id: pat.id, clinician_id: c1.id }]);
  const after1 = await b1.get(`/articles/${a.slug}`);
  assert.match(after1.body, /Article recommended\./);
  assert.match(after1.body, disabledOption(pat));
  assert.match(after1.body, enabledOption(other));

  // The second clinician sees it as already recommended; a forced POST stores nothing and keeps Dr One.
  assert.match((await b2.get(`/articles/${a.slug}`)).body, disabledOption(pat));
  await b2.post(`/articles/${a.id}/recommend`, { patientId: String(pat.id) });
  assert.deepEqual(await recs(a.id), [{ patient_id: pat.id, clinician_id: c1.id }]);
  assert.match((await b2.get(`/articles/${a.slug}`)).body, NOTHING);

  // The patient's list: title, recommender and a fixed date (Denver is the default zone).
  await q("UPDATE article_recommendations SET created_at = '2026-01-15T19:00:00Z' WHERE article_id = $1", [a.id]);
  const bp = await signIn(pat);
  const list = await bp.get("/articles/recommended");
  assert.equal(list.status, 200);
  assert.match(list.body, new RegExp(`<a href="/articles/${a.slug}">Carb counting basics</a>`));
  assert.equal(list.body.split("Carb counting basics</a>").length, 2, "listed once");
  assert.match(list.body, /Recommended by Dr One on January 15, 2026/);

  // Remove, then the option is enabled again and a new recommendation stores a row.
  const rm = await bp.post(`/articles/${a.id}/unrecommend`);
  assert.equal(rm.headers.location, "/articles/recommended");
  assert.match((await bp.get("/articles/recommended")).body, /Removed from recommended articles\./);
  assert.deepEqual(await recs(a.id), []);
  assert.match((await b2.get(`/articles/${a.slug}`)).body, enabledOption(pat));
  await b2.post(`/articles/${a.id}/recommend`, { patientId: String(pat.id) });
  assert.deepEqual(await recs(a.id), [{ patient_id: pat.id, clinician_id: c2.id }]);
});

test("AC2 only clinicians, only accepted links to active patients, only published articles", async () => {
  const a = await addArticle();
  const draft = await addArticle({ status: "draft" });
  const clin = await t0.makeUser({ role: "clinician" });
  const ok = await t0.makeUser({ name: "Okay Patient" });
  const others = {};
  for (const status of ["pending", "declined", "cancelled", "revoked"]) {
    others[status] = await t0.makeUser();
    await link(others[status], clin, status);
  }
  const disabled = await t0.makeUser({ active: false });
  const theirPatient = await t0.makeUser(); // the clinician is the patient on this link
  const stranger = await t0.makeUser();
  await link(ok, clin);
  await link(disabled, clin);
  await link(clin, theirPatient);
  const bc = await signIn(clin);

  const page = (await bc.get(`/articles/${a.slug}`)).body;
  assert.match(page, option(ok));
  for (const u of [...Object.values(others), disabled, theirPatient, stranger]) assert.doesNotMatch(page, option(u), String(u.id));

  const bad = [...Object.values(others), disabled, theirPatient, stranger].map((u) => String(u.id));
  for (const patientId of [...bad, "abc", "0", "", "2147483648", [["patientId", String(ok.id)], ["patientId", String(ok.id)]]]) {
    const form = Array.isArray(patientId) ? patientId : { patientId };
    assert.equal((await bc.post(`/articles/${a.id}/recommend`, form)).status, 303);
  }
  assert.equal((await bc.post(`/articles/${a.id}/recommend`, {})).status, 303);
  assert.deepEqual(await recs(a.id), [], "nothing stored for any of them, a repeated field or a missing one");
  assert.match((await bc.get(`/articles/${a.slug}`)).body, NOTHING);
  const d = await bc.post(`/articles/${draft.id}/recommend`, { patientId: String(ok.id) });
  assert.equal(d.headers.location, "/articles");
  assert.deepEqual(await recs(draft.id), []);
  assert.equal((await bc.post("/articles/abc/recommend", { patientId: String(ok.id) })).status, 404);

  // A user (even as the caregiver on an accepted link) and an admin get 403 before the id check.
  const carer = await t0.makeUser();
  await link(ok, carer);
  const admin = await t0.makeUser({ role: "admin" });
  for (const u of [carer, admin]) {
    const b = await signIn(u);
    assert.equal((await b.post(`/articles/${a.id}/recommend`, { patientId: String(ok.id) })).status, 403);
    assert.equal((await b.post("/articles/abc/recommend", { patientId: "abc" })).status, 403);
    assert.doesNotMatch((await b.get(`/articles/${a.slug}`)).body, /Recommend to a patient/);
  }
  const anon = t0.newBrowser();
  const out = await anon.post(`/articles/${a.id}/recommend`, { patientId: String(ok.id) });
  assert.equal(out.status, 303);
  assert.equal(out.headers.location, "/login");
  assert.doesNotMatch((await anon.get(`/articles/${a.slug}`)).body, /Recommend to a patient/);
  assert.deepEqual(await recs(a.id), []);

  // A clinician with no linked patients gets the Sharing hint and no form; an unlinked one never sees ok.
  const lone = await signIn(await t0.makeUser({ role: "clinician" }));
  const lonePage = (await lone.get(`/articles/${a.slug}`)).body;
  assert.match(lonePage, /Patients who share their data with you on the Sharing page appear here\./);
  assert.doesNotMatch(lonePage, option(ok));
  assert.doesNotMatch(lonePage, /<button type="submit">Recommend<\/button>/);
});

test("AC3 the patient's list: own items only, newest first, Remove only touches their own row", async () => {
  const a = await addArticle({ title: "Older pick" });
  const b = await addArticle({ title: "Newer pick" });
  const clin = await t0.makeUser({ role: "clinician" });
  const p1 = await t0.makeUser();
  const p2 = await t0.makeUser();
  await link(p1, clin);
  await link(p2, clin);
  const bc = await signIn(clin);
  for (const [p, art] of [[p1, a], [p1, b], [p2, a]]) await bc.post(`/articles/${art.id}/recommend`, { patientId: String(p.id) });
  await q("UPDATE article_recommendations SET created_at = '2026-01-10T12:00:00Z' WHERE article_id = $1", [a.id]);
  await q("UPDATE article_recommendations SET created_at = '2026-01-12T12:00:00Z' WHERE article_id = $1", [b.id]);

  const b1 = await signIn(p1);
  const list = (await b1.get("/articles/recommended")).body;
  assert.ok(list.indexOf("Newer pick") < list.indexOf("Older pick"), "newest first");
  assert.match(list, /<button type="submit">Remove<span class="visually-hidden">: Older pick<\/span><\/button>/);
  assert.doesNotMatch((await (await signIn(p2)).get("/articles/recommended")).body, /Newer pick/);

  await b1.post(`/articles/${a.id}/unrecommend`);
  const again = await b1.post(`/articles/${a.id}/unrecommend`);
  assert.equal(again.headers.location, "/articles/recommended");
  assert.deepEqual(await recs(a.id), [{ patient_id: p2.id, clinician_id: clin.id }], "the other patient's row stays");
  assert.equal((await b1.post("/articles/abc/unrecommend")).status, 404);

  assert.match((await (await signIn(await t0.makeUser())).get("/articles/recommended")).body, /No articles have been recommended to you yet\./);
  const anon = t0.newBrowser();
  const get = await anon.get("/articles/recommended");
  assert.equal(get.status, 302);
  assert.equal(get.headers.location, "/login");
  const post = await anon.post(`/articles/${b.id}/unrecommend`);
  assert.equal(post.headers.location, "/login");
  assert.equal((await recs(b.id)).length, 1);
});

test("AC4 unpublish hides and keeps; delete removes; a deleted clinician shows as Deleted account; a revoke keeps items", async () => {
  const a = await addArticle({ title: "Hidden for now" });
  const gone = await addArticle({ title: "Soon deleted" });
  const clin = await t0.makeUser({ role: "clinician", name: "Dr Leaving" });
  const pat = await t0.makeUser();
  await link(pat, clin);
  const bc = await signIn(clin);
  await bc.post(`/articles/${a.id}/recommend`, { patientId: String(pat.id) });
  await bc.post(`/articles/${gone.id}/recommend`, { patientId: String(pat.id) });
  const bp = await signIn(pat);
  // Every patient already has it: the hint, and no form.
  const full = (await bc.get(`/articles/${a.slug}`)).body;
  assert.match(full, /Every patient who shares with you already has this article\./);
  assert.doesNotMatch(full, /<button type="submit">Recommend<\/button>/);

  await q("UPDATE articles SET status = 'draft' WHERE id = $1", [a.id]);
  assert.doesNotMatch((await bp.get("/articles/recommended")).body, /Hidden for now/);
  assert.equal((await recs(a.id)).length, 1);
  await q("UPDATE articles SET status = 'published' WHERE id = $1", [a.id]);
  assert.match((await bp.get("/articles/recommended")).body, /Hidden for now/);

  await q("DELETE FROM articles WHERE id = $1", [gone.id]);
  assert.deepEqual(await recs(gone.id), []);

  await q("UPDATE care_links SET status = 'revoked' WHERE patient_id = $1", [pat.id]);
  assert.match((await bp.get("/articles/recommended")).body, /Hidden for now.*Recommended by Dr Leaving/s);
  await q("DELETE FROM users WHERE id = $1", [clin.id]);
  assert.match((await bp.get("/articles/recommended")).body, /Recommended by Deleted account/);
});

test("AC5 the Recommended for you link is for signed-in visitors; the delete confirm mentions recommendations", async () => {
  assert.doesNotMatch((await t0.newBrowser().get("/articles")).body, /Recommended for you/);
  assert.match((await (await signIn(await t0.makeUser())).get("/articles")).body, /<a href="\/articles\/recommended">Recommended for you<\/a>/);
  const a = await addArticle();
  const admin = await signIn(await t0.makeUser({ role: "admin" }));
  assert.match((await admin.get(`/articles/${a.id}/edit`)).body, /Its saves, likes and recommendations are deleted too\./);
});
