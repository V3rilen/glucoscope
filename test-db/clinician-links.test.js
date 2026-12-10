// T-025: clinicians send care links (R55); the recipient answers, the sender cancels (R33–R35);
// users can't invite a clinician (R32). Real app, real glucoscope_test database, synthetic rows.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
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
const REQUEST_SENT = /If that email belongs to a Glucoscope account, they&#39;ll see your request on their Sharing page\./;
const flashOf = (body) => body.match(/<p class="flash[^>]*>[^<]*<\/p>/)?.[0];
const linksBetween = async (patientId, caregiverId) =>
  (await q("SELECT id, status, invited_by FROM care_links WHERE patient_id = $1 AND caregiver_id = $2 ORDER BY id", [patientId, caregiverId])).rows;
const history = async (linkId) =>
  (await q("SELECT from_status, to_status, changed_by FROM care_link_history WHERE care_link_id = $1 ORDER BY id", [linkId])).rows;
const linkPath = (id, action = "") => `/sharing/links/${id}${action ? `/${action}` : ""}`;
const count = async () => (await q("SELECT count(*)::int AS n FROM care_links")).rows[0].n;

// The clinician sends a care link to the patient. Returns the new link id.
async function request(clinicianBrowser, patient) {
  const res = await clinicianBrowser.post("/sharing/patient-invites", { email: patient.email });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, "/sharing");
  return (await q("SELECT id FROM care_links WHERE patient_id = $1 ORDER BY id DESC LIMIT 1", [patient.id])).rows[0].id;
}

test("AC1 a clinician sends a care link; the patient sees the clinician and Accept, the clinician sees only the email and Cancel", async () => {
  const pat = await t0.makeUser({ name: "Pat Patient" });
  const clin = await t0.makeUser({ role: "clinician", name: "Dr Kim" });
  const bc = await signIn(clin);
  const res = await bc.post("/sharing/patient-invites", { email: pat.email.toUpperCase() });
  assert.equal(res.status, 303);
  const rows = await linksBetween(pat.id, clin.id);
  assert.deepEqual(rows.map((r) => [r.status, r.invited_by]), [["pending", "caregiver"]]);
  assert.deepEqual(await history(rows[0].id), [{ from_status: null, to_status: "pending", changed_by: clin.id }]);

  const clinPage = await bc.get("/sharing");
  assert.match(clinPage.body, REQUEST_SENT);
  const incoming = clinPage.body.split('id="incoming-heading"')[1];
  assert.match(incoming, new RegExp(pat.email));
  assert.match(incoming, />Cancel request</);
  assert.doesNotMatch(incoming, />Accept</);
  assert.doesNotMatch(clinPage.body, /Pat Patient/, "the patient's name is hidden until they accept");
  assert.equal(clinPage.body.split(pat.email).length - 1, 3, "the email shows once in the row (plus two hidden labels)");
  const clinHistory = await bc.get(linkPath(rows[0].id));
  assert.match(clinHistory.body, new RegExp(pat.email));
  assert.doesNotMatch(clinHistory.body, /Pat Patient/, "R37 hides the name too");
  assert.doesNotMatch((await bc.get(`/patients/${clin.id}/dashboard`)).body, /sharing invite/);

  const bp = await signIn(pat);
  const patPage = await bp.get("/sharing");
  const outgoing = patPage.body.split('id="incoming-heading"')[0];
  assert.match(outgoing, /Dr Kim/);
  assert.match(outgoing, new RegExp(clin.email));
  assert.match(outgoing, />Accept</);
  assert.match(outgoing, />Decline</);
  assert.doesNotMatch(outgoing, /Cancel invite/);
  assert.match((await bp.get(`/patients/${pat.id}/dashboard`)).body, /You have 1 sharing invite\./);

  // A patient-sent pending link still gives its caregiver Accept and Decline.
  const friend = await t0.makeUser();
  await bp.post("/sharing/invites", { email: friend.email });
  const friendPage = (await (await signIn(friend)).get("/sharing")).body.split('id="incoming-heading"')[1];
  assert.match(friendPage, />Accept</);
  assert.doesNotMatch(friendPage, /Cancel request/);
});

test("AC2 only the patient answers a clinician's care link; only the clinician cancels it", async () => {
  const pat = await t0.makeUser({ name: "Pat Patient" });
  const clin = await t0.makeUser({ role: "clinician", name: "Dr Kim" });
  const other = await t0.makeUser({ role: "clinician" });
  const [bp, bc, bo] = [await signIn(pat), await signIn(clin), await signIn(other)];
  const id = await request(bc, pat);
  await bc.get("/sharing"); // consume the request flash

  for (const [b, action] of [[bc, "accept"], [bc, "decline"], [bp, "cancel"], [bo, "accept"], [bo, "cancel"], [bo, "decline"]]) {
    assert.equal((await b.post(linkPath(id, action), {})).status, 303, action);
    assert.doesNotMatch((await b.get("/sharing")).body, /class="flash/);
  }
  assert.equal((await linksBetween(pat.id, clin.id))[0].status, "pending");
  assert.equal((await bc.get(`/patients/${pat.id}/dashboard`)).status, 404, "the clinician's own accept grants nothing");

  await bp.post(linkPath(id, "accept"), {});
  assert.match((await bp.get("/sharing")).body, /Invite accepted\./);
  assert.equal((await bc.get(`/patients/${pat.id}/dashboard`)).status, 200);
  assert.match((await bc.get("/sharing")).body, /Pat Patient/, "the name shows once accepted");
  await bc.post(linkPath(id, "revoke"), {});
  assert.deepEqual((await history(id)).map((h) => [h.to_status, h.changed_by]), [["pending", clin.id], ["accepted", pat.id], ["revoked", clin.id]]);

  const d = await request(bc, pat);
  await bp.post(linkPath(d, "decline"), {});
  const x = await request(bc, pat);
  await bc.post(linkPath(x, "cancel"), {});
  assert.match((await bc.get("/sharing")).body, /Invite cancelled\./);
  const y = await request(bc, pat);
  await bp.post(linkPath(y, "accept"), {});
  await bp.post(linkPath(y, "revoke"), {}); // the patient may stop it too
  assert.deepEqual((await linksBetween(pat.id, clin.id)).map((r) => r.status), ["revoked", "declined", "cancelled", "revoked"]);
});

test("AC3 only clinicians send care links; every well-formed email gets the same reply", async () => {
  const pat = await t0.makeUser();
  const clin = await t0.makeUser({ role: "clinician" });
  const disabled = await t0.makeUser({ active: false });

  // A user and an admin get 403 before validation; signed out → /login. Nothing stored.
  const before = await count();
  for (const role of ["user", "admin"]) {
    const b = await signIn(await t0.makeUser({ role }));
    for (const email of [pat.email, "not-an-email"]) assert.equal((await b.post("/sharing/patient-invites", { email })).status, 403, `${role} ${email}`);
    assert.doesNotMatch((await b.get("/sharing")).body, /patient-invites/, `${role} sees no form`);
  }
  const anon = await t0.newBrowser().post("/sharing/patient-invites", { email: pat.email });
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.location, "/login");
  assert.equal(await count(), before);

  const bc = await signIn(clin);
  assert.match((await bc.get("/sharing")).body, /<label for="patient-email">Patient's email address<\/label>/);
  await request(bc, pat);
  const replies = [];
  for (const email of ["nobody@example.test", disabled.email, clin.email, pat.email]) { // unknown, disabled, self, already open
    assert.equal((await bc.post("/sharing/patient-invites", { email })).status, 303, email);
    replies.push(flashOf((await bc.get("/sharing")).body));
  }
  assert.equal(new Set(replies).size, 1, "byte-identical flashes");
  assert.match(replies[0], REQUEST_SENT);
  // An open patient-sent link for the pair blocks a request too.
  const friendPat = await t0.makeUser();
  await q("INSERT INTO care_links (patient_id, caregiver_id, status) VALUES ($1, $2, 'accepted')", [friendPat.id, clin.id]);
  await bc.post("/sharing/patient-invites", { email: friendPat.email });
  assert.equal((await linksBetween(friendPat.id, clin.id)).length, 1);
  assert.equal(await count(), before + 2);

  const bad = await bc.post("/sharing/patient-invites", { email: "not-an-email" });
  assert.equal(bad.status, 422);
  assert.match(bad.body, /<a href="#patient-email">Enter an email address like name@example\.com\.<\/a>/);
  assert.match(bad.body, /id="patient-email"[^>]*value="not-an-email"[^>]*aria-invalid="true"/);
  assert.doesNotMatch(bad.body, /id="invite-email"[^>]*aria-invalid/, "the other form is untouched");
  assert.equal(await count(), before + 2);
});

test("AC4 nobody can invite a clinician; inviting a user or admin works as before", async () => {
  const clin = await t0.makeUser({ role: "clinician" });
  const user = await t0.makeUser();
  const admin = await t0.makeUser({ role: "admin" });
  for (const role of ["user", "admin", "clinician"]) {
    const sender = await t0.makeUser({ role });
    const b = await signIn(sender);
    const page = (await b.get("/sharing")).body;
    assert.match(page, /To share with a clinician, ask them to send you a care link\./);
    await b.post("/sharing/invites", { email: clin.email });
    const toClinician = flashOf((await b.get("/sharing")).body);
    await b.post("/sharing/invites", { email: user.email });
    const toUser = flashOf((await b.get("/sharing")).body);
    assert.match(toUser, /they&#39;ll see your invite/);
    assert.equal(toClinician, toUser, `${role}: byte-identical flashes`);
    await b.post("/sharing/invites", { email: admin.email });
    assert.deepEqual(await linksBetween(sender.id, clin.id), [], `${role}: no link to the clinician`);
    assert.deepEqual((await linksBetween(sender.id, user.id)).map((r) => [r.status, r.invited_by]), [["pending", "patient"]]);
    assert.equal((await linksBetween(sender.id, admin.id)).length, 1);
  }
});

test("AC5 existing links keep working: a pending invite to a clinician can be accepted; a role change keeps access", async () => {
  const pat = await t0.makeUser();
  const clin = await t0.makeUser({ role: "clinician" });
  const [pending] = (await q("INSERT INTO care_links (patient_id, caregiver_id, status) VALUES ($1, $2, 'pending') RETURNING id", [pat.id, clin.id])).rows;
  const bc = await signIn(clin);
  await bc.post(linkPath(pending.id, "accept"), {});
  assert.equal((await linksBetween(pat.id, clin.id))[0].status, "accepted");
  assert.equal((await bc.get(`/patients/${pat.id}/dashboard`)).status, 200);

  const carer = await t0.makeUser();
  await q("INSERT INTO care_links (patient_id, caregiver_id, status) VALUES ($1, $2, 'accepted')", [pat.id, carer.id]);
  await q("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'clinician') WHERE id = $1", [carer.id]);
  assert.equal((await (await signIn(carer)).get(`/patients/${pat.id}/dashboard`)).status, 200);
});
