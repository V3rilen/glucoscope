// T-028: support tickets (R58–R67). Real app, real glucoscope_test database, synthetic rows.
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
const VALID = { category: "bug", subject: "Chart is blank", body: "The chart shows nothing.\r\nSince Monday." };
const tickets = async (userId) => (await q("SELECT id, category, subject, status FROM support_tickets WHERE user_id = $1 ORDER BY id", [userId])).rows;
const history = async (id) => (await q("SELECT from_status, to_status, changed_by FROM ticket_history WHERE ticket_id = $1 ORDER BY id", [id])).rows;
const messages = async (id) => (await q("SELECT author_id, body FROM ticket_messages WHERE ticket_id = $1 ORDER BY id", [id])).rows;
// The newest flash on the page (a redirect's flash is queued behind any not yet shown).
const flashOf = (body) => [...body.matchAll(/<p class="flash[^>]*>([^<]*)<\/p>/g)].at(-1)?.[1] ?? null;

// Files a ticket as `user` and returns its id.
let filed = 0;
async function file(user, fields = {}) {
  const b = await signIn(user);
  const res = await b.post("/support", { ...VALID, subject: `Subject ${++filed}`, ...fields });
  assert.equal(res.status, 303);
  return Number(res.headers.location.split("/").at(-1));
}
function spyOn(t) {
  const spy = t.mock.method(pg.Pool.prototype, "query");
  return (table) => spy.mock.calls.filter((c) => String(c.arguments[0]).includes(table)).length;
}

test("AC1 any role files a ticket: ticket, first message and history; it lists on /support; invalid input is a 422 that stores nothing", async () => {
  for (const role of ["user", "clinician", "admin"]) {
    const u = await t0.makeUser({ role });
    const b = await signIn(u);
    assert.match((await b.get("/support")).body, /You haven't sent any tickets yet\. <a href="\/support\/new">New ticket<\/a>/);
    assert.equal((await b.get("/support/new")).status, 200);
    const res = await b.post("/support", VALID);
    assert.equal(res.status, 303);
    const [t] = await tickets(u.id);
    assert.equal(res.headers.location, `/support/${t.id}`);
    assert.deepEqual([t.category, t.subject, t.status], ["bug", "Chart is blank", "open"]);
    assert.deepEqual(await messages(t.id), [{ author_id: u.id, body: "The chart shows nothing.\nSince Monday." }]);
    assert.deepEqual(await history(t.id), [{ from_status: null, to_status: "open", changed_by: u.id }]);
    const page = await b.get(res.headers.location);
    assert.equal(flashOf(page.body), "Your ticket has been sent.");
    assert.match(page.body, /Ticket opened/);
    assert.match((await b.get("/support")).body, /Chart is blank[\s\S]*Bug report[\s\S]*Open/);
  }

  const u = await t0.makeUser();
  const b = await signIn(u);
  const bad = [
    [{ category: "" }, /Choose what this ticket is about\./],
    [{ category: "nope" }, /Choose what this ticket is about\./],
    [{ subject: "  " }, /Write a subject of up to 150 characters\./],
    [{ subject: "s".repeat(151) }, /Write a subject of up to 150 characters\./],
    [{ body: "" }, /Write between 1 and 5000 characters\./],
    [{ body: "b".repeat(5001) }, /Write between 1 and 5000 characters\./],
  ];
  for (const [fields, copy] of bad) {
    const res = await b.post("/support", { ...VALID, ...fields });
    assert.equal(res.status, 422, JSON.stringify(fields).slice(0, 40));
    assert.match(res.body, copy);
    assert.match(res.body, /class="error-summary"/);
  }
  const kept = await b.post("/support", { ...VALID, body: "" });
  assert.match(kept.body, /value="Chart is blank"/);
  assert.match(kept.body, /value="bug" required checked/);
  const repeated = await b.send("POST", "/support", { form: new URLSearchParams([["category", "bug"], ["subject", "a"], ["subject", "b"], ["body", "x"]]) });
  assert.equal(repeated.status, 422);
  assert.equal((await tickets(u.id)).length, 0);
});

test("AC2 another user's ticket is a 404 for every role and takes no reply; malformed ids query nothing; signed out goes to /login", async (t) => {
  const owner = await t0.makeUser();
  const id = await file(owner);
  for (const role of ["user", "clinician", "admin"]) {
    const b = await signIn(await t0.makeUser({ role }));
    assert.equal((await b.get(`/support/${id}`)).status, 404, role);
    assert.equal((await b.post(`/support/${id}/messages`, { body: "hi" })).status, 404, role);
  }
  assert.equal((await messages(id)).length, 1);

  const b = await signIn(owner);
  const count = spyOn(t);
  for (const bad of ["0", "01", "abc", "2147483648", "-1"]) {
    assert.equal((await b.get(`/support/${bad}`)).status, 404, bad);
  }
  assert.equal(count("support_tickets"), 0);

  const anon = t0.newBrowser();
  for (const p of ["/support", "/support/new", `/support/${id}`]) {
    const res = await anon.get(p);
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, "/login");
  }
  assert.equal((await anon.post("/support", VALID)).headers.location, "/login");
});

test("AC3 users and clinicians get 403 on every admin ticket path, before any id check or validation", async () => {
  const id = await file(await t0.makeUser());
  for (const role of ["user", "clinician"]) {
    const b = await signIn(await t0.makeUser({ role }));
    for (const p of ["/admin/tickets", `/admin/tickets/${id}`, "/admin/tickets/abc"]) {
      assert.equal((await b.get(p)).status, 403, `${role} GET ${p}`);
    }
    for (const p of ["start", "complete", "wont-complete", "messages"]) {
      assert.equal((await b.post(`/admin/tickets/${id}/${p}`, { body: "" })).status, 403, `${role} ${p}`);
      assert.equal((await b.post(`/admin/tickets/abc/${p}`, {})).status, 403, `${role} malformed ${p}`);
    }
  }
  assert.equal((await tickets((await q("SELECT user_id FROM support_tickets WHERE id = $1", [id])).rows[0].user_id))[0].status, "open");
  assert.equal((await t0.newBrowser().get("/admin/tickets")).headers.location, "/login");
});

test("AC4 the admin list shows every user's tickets, filters by status, pages at 25 keeping the filter, and has empty states", async () => {
  await q("DELETE FROM support_tickets");
  const admin = await signIn(await t0.makeUser({ role: "admin" }));
  assert.match((await admin.get("/admin/tickets")).body, /No open tickets\./);
  assert.match((await admin.get("/admin/tickets?status=all")).body, /No tickets yet\./);

  const a = await t0.makeUser({ name: "Ada Filer" });
  const b = await t0.makeUser({ name: "Bo Filer" });
  // 26 open tickets with distinct, explicit times (oldest first), plus one in progress.
  for (let n = 1; n <= 26; n++) {
    await q("INSERT INTO support_tickets (user_id, category, subject, created_at) VALUES ($1, 'help', $2, timestamptz '2026-01-01' + $3 * interval '1 minute')", [n % 2 ? a.id : b.id, `T${String(n).padStart(2, "0")}`, n]);
  }
  await q("INSERT INTO support_tickets (user_id, category, subject, status) VALUES ($1, 'feature', 'Busy one', 'in_progress')", [a.id]);

  const first = await admin.get("/admin/tickets");
  assert.match(first.body, /Ada Filer/);
  assert.match(first.body, /Bo Filer/);
  assert.equal((first.body.match(/<td><a href="\/admin\/tickets\/\d+">/g) ?? []).length, 25);
  assert.match(first.body, /T26[\s\S]*T02/);
  assert.doesNotMatch(first.body, />T01</);
  assert.doesNotMatch(first.body, /Busy one/);
  assert.match(first.body, /href="\/admin\/tickets\?status=open&amp;page=2"/);
  assert.match(first.body, /<a href="\/admin\/tickets\?status=open" aria-current="page">Open<\/a>/);
  const second = await admin.get("/admin/tickets?status=open&page=2");
  assert.match(second.body, />T01</);

  assert.match((await admin.get("/admin/tickets?status=in_progress")).body, /Busy one/);
  assert.doesNotMatch((await admin.get("/admin/tickets?status=in_progress")).body, />T01</);
  assert.match((await admin.get("/admin/tickets?status=completed")).body, /No completed tickets\./);
  assert.match((await admin.get("/admin/tickets?status=wont_complete")).body, /No won&#39;t complete tickets\./);
  assert.match((await admin.get("/admin/tickets?status=all")).body, /Busy one/);
  assert.match((await admin.get("/admin/tickets?status=bogus")).body, /aria-current="page">Open</);
});

test("AC5 admin status changes follow only the allowed moves, one history row each; others change nothing; the filer sees them", async () => {
  const filer = await t0.makeUser();
  const adminUser = await t0.makeUser({ role: "admin", name: "Ann Admin" });
  const admin = await signIn(adminUser);
  const quiet = async (id, action) => {
    const res = await admin.post(`/admin/tickets/${id}/${action}`, {});
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `/admin/tickets/${id}`);
    assert.equal(flashOf((await admin.get(res.headers.location)).body), null, action);
  };

  const id = await file(filer);
  await quiet(id, "complete"); // open → completed is not allowed
  await admin.post(`/admin/tickets/${id}/start`, {});
  assert.equal(flashOf((await admin.get(`/admin/tickets/${id}`)).body), "Ticket marked in progress.");
  await quiet(id, "start"); // a repeat
  await admin.post(`/admin/tickets/${id}/complete`, {});
  assert.equal(flashOf((await admin.get(`/admin/tickets/${id}`)).body), "Ticket marked completed.");
  await quiet(id, "wont-complete"); // final
  assert.deepEqual((await history(id)).map((h) => [h.from_status, h.to_status, h.changed_by]), [
    [null, "open", filer.id], ["open", "in_progress", adminUser.id], ["in_progress", "completed", adminUser.id],
  ]);

  const page = (await (await signIn(filer)).get(`/support/${id}`)).body;
  assert.match(page, /<dt>Status<\/dt><dd>Completed<\/dd>/);
  assert.match(page, /Marked in progress<\/td><td>Ann Admin/);
  assert.match(page, /Marked completed/);

  // Won't complete from either active state records the right from_status.
  const fromOpen = await file(filer);
  await admin.post(`/admin/tickets/${fromOpen}/wont-complete`, {});
  const fromProgress = await file(filer);
  await admin.post(`/admin/tickets/${fromProgress}/start`, {});
  await admin.post(`/admin/tickets/${fromProgress}/wont-complete`, {});
  assert.deepEqual((await history(fromOpen)).at(-1), { from_status: "open", to_status: "wont_complete", changed_by: adminUser.id });
  assert.deepEqual((await history(fromProgress)).at(-1), { from_status: "in_progress", to_status: "wont_complete", changed_by: adminUser.id });
  // An unknown ticket is a quiet 303 too; its page is the 404.
  await admin.post("/admin/tickets/2147483647/start", {});
  assert.equal((await admin.get("/admin/tickets/2147483647")).status, 404);
});

test("AC6 the filer and admins reply on an active ticket and see each other; a closed ticket takes no reply on either route", async () => {
  const filer = await t0.makeUser({ name: "Fay Filer" });
  const adminUser = await t0.makeUser({ role: "admin", name: "Ann Admin" });
  const [bf, ba] = [await signIn(filer), await signIn(adminUser)];
  const id = await file(filer);

  const r1 = await ba.post(`/admin/tickets/${id}/messages`, { body: "Can you try again?" });
  assert.equal(r1.headers.location, `/admin/tickets/${id}`);
  assert.equal(flashOf((await ba.get(r1.headers.location)).body), "Reply sent.");
  const r2 = await bf.post(`/support/${id}/messages`, { body: "Still blank." });
  assert.equal(r2.headers.location, `/support/${id}`);
  assert.match((await bf.get(`/support/${id}`)).body, /Ann Admin \(Admin\)[\s\S]*Can you try again\?[\s\S]*You[\s\S]*Still blank\./);
  assert.match((await ba.get(`/admin/tickets/${id}`)).body, /Fay Filer[\s\S]*Still blank\./);
  const empty = await bf.post(`/support/${id}/messages`, { body: " " });
  assert.equal(empty.status, 422);
  assert.match(empty.body, /Write between 1 and 5000 characters\./);

  await ba.post(`/admin/tickets/${id}/wont-complete`, {});
  const before = (await messages(id)).length;
  for (const [b, p] of [[bf, `/support/${id}`], [ba, `/admin/tickets/${id}`]]) {
    const res = await b.post(`${p}/messages`, { body: "One more thing" });
    assert.equal(res.status, 303);
    const page = (await b.get(p)).body;
    assert.equal(flashOf(page), "This ticket is closed, so it can&#39;t take new replies. If you still need help, send a new ticket.");
    assert.doesNotMatch(page, /id="reply-body"/);
  }
  assert.equal((await messages(id)).length, before);
  assert.match((await bf.get(`/support/${id}`)).body, /<a href="\/support\/new">send a new ticket<\/a>/);
});

test("AC8 the Support link is for signed-in users; the admin sub-nav has Tickets; the forms are labelled", async () => {
  assert.doesNotMatch((await t0.newBrowser().get("/")).body, /href="\/support"/);
  const b = await signIn(await t0.makeUser());
  assert.match((await b.get("/")).body, /<a href="\/support">Support<\/a>/);
  const admin = await signIn(await t0.makeUser({ role: "admin" }));
  assert.match((await admin.get("/admin/tickets")).body, /<a href="\/admin\/tickets" aria-current="page">Tickets<\/a>/);
  assert.match((await admin.get("/admin/users")).body, /<a href="\/admin\/tickets">Tickets<\/a>/);
  const bad = await b.post("/support", { ...VALID, subject: "" });
  assert.match(bad.body, /<legend>What is this about\?<\/legend>/);
  assert.match(bad.body, /<label for="ticket-subject">Subject<\/label>/);
  assert.match(bad.body, /<a href="#ticket-subject">/);
  assert.match(bad.body, /aria-invalid="true" aria-describedby="ticket-subject-error"/);
});

test("AC10 double submits: a second identical ticket goes to the first; a closed one frees the subject; an identical reply is stored once", async () => {
  const filer = await t0.makeUser();
  const b = await signIn(filer);
  const first = await b.post("/support", VALID);
  const second = await b.post("/support", VALID);
  assert.equal(second.status, 303);
  assert.equal(second.headers.location, first.headers.location);
  assert.equal(flashOf((await b.get(second.headers.location)).body), "You already have an open ticket with this subject, so we didn&#39;t send a new one. Add any details as a reply.");
  assert.equal((await tickets(filer.id)).length, 1);
  const id = (await tickets(filer.id))[0].id;
  assert.equal((await history(id)).length, 1);

  const admin = await signIn(await t0.makeUser({ role: "admin" }));
  for (const [br, p] of [[b, `/support/${id}`], [admin, `/admin/tickets/${id}`]]) {
    for (let n = 0; n < 2; n++) {
      const res = await br.post(`${p}/messages`, { body: "Same words" });
      assert.equal(res.status, 303);
      assert.equal(flashOf((await br.get(p)).body), "Reply sent.");
    }
  }
  assert.equal((await messages(id)).filter((m) => m.body === "Same words").length, 2, "one per author");

  await admin.post(`/admin/tickets/${id}/start`, {});
  await admin.post(`/admin/tickets/${id}/complete`, {});
  const again = await b.post("/support", VALID);
  assert.notEqual(again.headers.location, first.headers.location);
  assert.equal((await tickets(filer.id)).length, 2);
});

test("AC7 deleting the filer's account removes their tickets; an admin's replies stay as Deleted account", async () => {
  const filer = await t0.makeUser();
  const adminUser = await t0.makeUser({ role: "admin" });
  const id = await file(filer);
  await (await signIn(adminUser)).post(`/admin/tickets/${id}/messages`, { body: "On it." });
  await q("DELETE FROM users WHERE id = $1", [adminUser.id]);
  assert.match((await (await signIn(filer)).get(`/support/${id}`)).body, /Deleted account[\s\S]*On it\./);
  await q("DELETE FROM users WHERE id = $1", [filer.id]);
  assert.equal((await q("SELECT count(*)::int AS n FROM support_tickets WHERE id = $1", [id])).rows[0].n, 0);
  assert.equal((await messages(id)).length, 0);
});
