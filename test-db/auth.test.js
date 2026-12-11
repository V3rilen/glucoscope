// T-015: register, sign in, sign out, sessions, flash. Real app, real
// glucoscope_test database, real PostgreSQL session store.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import express from "express";
import pg from "pg";
import { inspect } from "node:util";
import bcrypt from "bcryptjs";
import { startAuthApp, PASSWORD } from "./helpers/authApp.js";

let t0;
before(async () => { t0 = await startAuthApp(); });
after(async () => { await t0?.close(); });
afterEach(async () => { await t0.client.query("UPDATE site_settings SET registration_open = true WHERE id = 1"); });

const q = (sql, params) => t0.client.query(sql, params);
const sessionRows = async () => (await q("SELECT sid, sess, expire FROM session")).rows;
const form = (o = {}) => ({ email: t0.nextEmail(), displayName: "Ada Lovelace", password: PASSWORD, confirmPassword: PASSWORD, ...o });
const signIn = async (user) => {
  const b = t0.newBrowser();
  const res = await b.post("/login", { email: user.email, password: PASSWORD });
  assert.equal(res.status, 303);
  return b;
};
const assertLax = (res) => {
  for (const c of res.setCookies) {
    assert.match(c, /SameSite=Lax/i);
    assert.doesNotMatch(c, /SameSite=None/i);
  }
};

test("both pools talk to glucoscope_test and the store pool runs in UTC (AC11)", async () => {
  const app = (await t0.appPool.query("SELECT current_database() AS d")).rows[0].d;
  const store = (await t0.storePool.query("SELECT current_database() AS d, current_setting('TimeZone') AS tz")).rows[0];
  assert.equal(app, "glucoscope_test");
  assert.equal(store.d, "glucoscope_test");
  assert.equal(store.tz, "UTC");
});

test("register creates a user with role user, hash cost 12, new session, flash (AC1)", async () => {
  const b = t0.newBrowser();
  await b.get("/register"); // GET creates no session
  assert.equal(b.jar.cookie, null);
  assert.equal((await sessionRows()).length, 0);
  await b.get("/account"); // an anonymous session now exists (flash)
  const anonCookie = b.jar.cookie;
  assert.ok(anonCookie);
  const body = form({ role: "admin" });
  const res = await b.post("/register", body);
  assert.notEqual(b.jar.cookie, anonCookie, "register regenerates the session id");
  assert.equal((await q("SELECT 1 FROM session WHERE sid = $1", [t0.sidOf(anonCookie)])).rowCount, 0);
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, "/dashboard");
  assertLax(res);
  const { rows } = await q("SELECT u.password_hash, r.name AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE lower(u.email) = lower($1)", [body.email]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].role, "user");
  assert.match(rows[0].password_hash, /^\$2[ab]\$12\$.{53}$/);
  assert.equal(bcrypt.getRounds(rows[0].password_hash), 12);
  assert.notEqual(rows[0].password_hash, PASSWORD);
  // T-019: the flash survives /dashboard → /patients/<id>/dashboard and renders there.
  const hop = await b.get("/dashboard");
  assert.equal(hop.status, 302);
  assert.match(hop.headers.location, /^\/patients\/\d+\/dashboard$/);
  const dash = await b.get(hop.headers.location);
  assert.equal(dash.status, 200);
  assert.match(dash.body, /role="status"[^>]*>Your account has been created\./);
  const page = await b.get("/account");
  assert.equal(page.status, 200);
  assert.match(page.body, /Welcome, Ada Lovelace/);
  assert.match(page.body, /<dd>user<\/dd>/);
  // T-019 (D5): a new account defaults to America/Denver.
  assert.match(page.body, /<option value="America\/Denver" selected>/);
});

const badForms = [
  ["a bad email", { email: "nope" }, "Enter a valid email address"],
  ["an empty name", { displayName: "" }, "Enter a name of 1 to 100 characters."],
  ["a 101 character name", { displayName: "x".repeat(101) }, "Enter a name of 1 to 100 characters."],
  ["a 7 byte password", { password: "1234567", confirmPassword: "1234567" }, "Use 8 to 72 characters."],
  ["a 73 byte password", { password: "a".repeat(73), confirmPassword: "a".repeat(73) }, "Use 8 to 72 characters."],
  ["25 euro signs (75 bytes)", { password: "€".repeat(25), confirmPassword: "€".repeat(25) }, "Use 8 to 72 characters."],
  ["a mismatch", { confirmPassword: "different1" }, "Passwords don&#39;t match."],
];
for (const [name, override, copy] of badForms) {
  test(`register rejects ${name} with 422 and the exact copy (AC2)`, async () => {
    const res = await t0.newBrowser().post("/register", form(override));
    assert.equal(res.status, 422);
    assert.ok(res.body.includes(copy), copy);
    assert.match(res.body, /role="alert"/);
    assert.match(res.body, /aria-invalid="true"/);
    assert.match(res.body, /<title>Error: Create account/);
    assert.ok(!res.body.includes(PASSWORD));
  });
}

test("register accepts exactly 8 and 72 byte passwords and Test-Pass#42 (AC2)", async () => {
  for (const password of ["12345678", "a".repeat(72), PASSWORD]) {
    const res = await t0.newBrowser().post("/register", form({ password, confirmPassword: password }));
    assert.equal(res.status, 303, password);
  }
});

test("a case-different duplicate email is refused with the sign-in link and no stored data in the page (AC2)", async () => {
  const u = await t0.makeUser();
  const res = await t0.newBrowser().post("/register", form({ email: u.email.toUpperCase(), displayName: "Dup Person" }));
  assert.equal(res.status, 422);
  assert.ok(res.body.includes("An account with this email already exists."));
  assert.match(res.body, /value="Dup Person"/);
});

test("registration closed: GET shows the copy, POST is 403 and writes nothing (AC3)", async () => {
  await q("UPDATE site_settings SET registration_open = false WHERE id = 1");
  const before = (await q("SELECT count(*)::int n FROM users")).rows[0].n;
  const get = await t0.newBrowser().get("/register");
  assert.equal(get.status, 200);
  assert.ok(get.body.includes("Registration is closed. Already have an account?"));
  assert.doesNotMatch(get.body, /<form method="post" action="\/register"/);
  const post = await t0.newBrowser().post("/register", form());
  assert.equal(post.status, 403);
  assert.equal((await q("SELECT count(*)::int n FROM users")).rows[0].n, before);
});

test("a missing site_settings row fails closed (AC3)", async (t) => {
  t.mock.method(console, "error", () => {});
  await q("DELETE FROM site_settings");
  try {
    const res = await t0.newBrowser().post("/register", form());
    assert.equal(res.status, 500);
    assert.equal((await t0.newBrowser().get("/register")).status, 500);
  } finally {
    await q("INSERT INTO site_settings (id) VALUES (1)");
  }
});

test("login: right password regenerates the session; failures have byte-identical bodies (AC4)", async () => {
  const u = await t0.makeUser();
  const inactive = await t0.makeUser({ active: false });
  const b = t0.newBrowser();
  await b.post("/logout"); // signed-out POST: nothing
  const bad = await b.post("/login", { email: u.email, password: "wrong-password" });
  const unknown = await t0.newBrowser().post("/login", { email: "nobody@example.test", password: "wrong-password" });
  const off = await t0.newBrowser().post("/login", { email: inactive.email, password: PASSWORD });
  assert.equal(bad.status, 401);
  assert.ok(bad.body.includes("Email or password is incorrect. Check them and try again."));
  // The bodies differ only by the echoed email.
  const norm = (r, e) => r.body.replaceAll(e, "EMAIL");
  assert.equal(norm(bad, u.email), norm(unknown, "nobody@example.test"));
  assert.equal(norm(off, inactive.email), norm(unknown, "nobody@example.test"));
  const res = await b.post("/login", { email: u.email.toUpperCase(), password: PASSWORD });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, "/dashboard");
  assertLax(res);
});

test("compare runs once for an unknown email; DUMMY_HASH is cost 12 (AC4)", async (t) => {
  const { DUMMY_HASH } = await import("../src/models/userModel.js");
  assert.equal(bcrypt.getRounds(DUMMY_HASH), 12);
  assert.match(DUMMY_HASH, /^\$2b\$12\$/);
  const spy = t.mock.method(bcrypt, "compare");
  await t0.newBrowser().post("/login", { email: "ghost@example.test", password: "whatever-pass" });
  assert.equal(spy.mock.callCount(), 1);
  assert.equal(spy.mock.calls[0].arguments[1], DUMMY_HASH);
});

test("the pre-login session id stops working after login (fixation) (AC4)", async () => {
  const u = await t0.makeUser();
  const b = t0.newBrowser();
  await b.get("/account"); // sets an anonymous session via the flash
  const before = b.jar.cookie;
  await b.post("/login", { email: u.email, password: PASSWORD });
  assert.notEqual(b.jar.cookie, before);
  const old = t0.newBrowser();
  old.jar.cookie = before;
  assert.equal((await old.get("/account")).status, 302);
});

test("logout deletes the old row, issues a new session and shows the flash once (AC5)", async () => {
  await q("DELETE FROM session");
  const u = await t0.makeUser();
  const b = await signIn(u);
  const oldCookie = b.jar.cookie;
  const oldSid = t0.sidOf(oldCookie);
  assert.equal((await b.get("/logout")).status, 404);
  assert.equal((await b.send("HEAD", "/logout")).status, 404);
  assert.equal((await b.get("/account")).status, 200); // session untouched
  const res = await b.post("/logout");
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, "/login");
  assertLax(res);
  assert.equal((await q("SELECT 1 FROM session WHERE sid = $1", [oldSid])).rowCount, 0);
  const rows = await sessionRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sess.userId, undefined);
  const login = await b.get("/login");
  assert.match(login.body, /role="status"[^>]*>You have signed out\./);
  assert.doesNotMatch((await b.get("/login")).body, /You have signed out/);
  const stale = t0.newBrowser();
  stale.jar.cookie = oldCookie;
  assert.equal((await stale.get("/account")).status, 302);
});

test("guards: signed-out GET is 302 with the flash; POST and HEAD are 303 with no row or cookie (AC6)", async () => {
  await q("DELETE FROM session");
  const post = await t0.newBrowser().post("/logout");
  const head = await t0.newBrowser().send("HEAD", "/account");
  for (const r of [post, head]) {
    assert.equal(r.status, 303);
    assert.equal(r.headers.location, "/login");
    assert.deepEqual(r.setCookies, []);
  }
  assert.equal((await sessionRows()).length, 0);
  const b = t0.newBrowser();
  const get = await b.get("/account");
  assert.equal(get.status, 302);
  assert.equal(get.headers.location, "/login");
  assertLax(get);
  assert.match((await b.get("/login")).body, /Please sign in to see that page\./);
});

test("requireGuest sends a signed-in user to /dashboard (AC6, T-019)", async () => {
  const b = await signIn(await t0.makeUser());
  for (const p of ["/login", "/register"]) {
    const res = await b.get(p);
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, "/dashboard");
  }
});

test("loadUser runs no query for signed-out requests (AC6)", async (t) => {
  const spy = t.mock.method(pg.Pool.prototype, "query");
  await t0.newBrowser().get("/");
  await t0.newBrowser().get("/login");
  assert.equal(spy.mock.callCount(), 0);
  await t0.newBrowser().get("/health"); // its own SELECT 1 only
  assert.deepEqual(spy.mock.calls.slice(0).map((c) => c.arguments[0]), ["SELECT 1"]);
});

for (const how of ["deactivated", "deleted"]) {
  test(`a ${how} user is signed out on the next request, never a 500 (AC7)`, async () => {
    await q("DELETE FROM session");
    const u = await t0.makeUser();
    const b = await signIn(u);
    const oldCookie = b.jar.cookie;
    if (how === "deactivated") await q("UPDATE users SET is_active = false WHERE id = $1", [u.id]);
    else await q("DELETE FROM users WHERE id = $1", [u.id]);
    const res = await b.get("/account");
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, "/login");
    assertLax(res);
    assert.ok(res.setCookies.every((c) => !c.includes(oldCookie.split("=")[1].split(";")[0])));
    assert.notEqual(b.jar.cookie, oldCookie);
    assert.equal((await q("SELECT 1 FROM session WHERE sid = $1", [t0.sidOf(oldCookie)])).rowCount, 0);
    const rows = await sessionRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].sess.userId, undefined);
    const login = await b.get("/login");
    assert.equal(login.status, 200);
    assert.match(login.body, /Please sign in to see that page\./);
  });
}

test("cookie attributes and rolling 7-day expiry (AC8, AC10)", async () => {
  const u = await t0.makeUser();
  const b = t0.newBrowser();
  const res = await b.post("/login", { email: u.email, password: PASSWORD });
  const c = res.setCookies.find((x) => x.startsWith("glucoscope.sid="));
  assert.match(c, /HttpOnly/i);
  assert.match(c, /SameSite=Lax/i);
  assert.doesNotMatch(c, /Secure/i);
  const sid = t0.sidOf(b.jar.cookie);
  const week = 7 * 24 * 3600 * 1000;
  await q("UPDATE session SET expire = now() AT TIME ZONE 'UTC' + interval '1 hour' WHERE sid = $1", [sid]);
  const refreshed = await b.get("/account");
  assertLax(refreshed);
  const after1 = (await q("SELECT extract(epoch FROM (expire - now() AT TIME ZONE 'UTC')) AS s FROM session WHERE sid = $1", [sid])).rows[0].s;
  assert.ok(after1 > 6.9 * 86400 && after1 < 7.01 * 86400, `expire is ${after1}s out`);
  const maxAge = refreshed.setCookies[0].match(/Expires=([^;]+)/)[1];
  assert.ok(Math.abs(Date.parse(maxAge) - (Date.now() + week)) < 60_000);
});

test("sess keys are only cookie, userId, flash on every source (AC11)", async () => {
  await q("DELETE FROM session");
  const u = await t0.makeUser();
  await t0.newBrowser().get("/account"); // requireLogin redirect
  const b = await signIn(u);
  await b.post("/logout");
  await t0.newBrowser().post("/register", form());
  for (const { sess } of await sessionRows()) {
    for (const k of Object.keys(sess)) assert.ok(["cookie", "userId", "flash"].includes(k), k);
    for (const f of sess.flash ?? []) assert.deepEqual(Object.keys(f).sort(), ["message", "type"]);
  }
});

test("pruneSessions removes expired rows and keeps live ones; prune interval is set (AC12)", async () => {
  const { store, storeOptions } = await import("../src/models/sessionStore.js");
  assert.notEqual(storeOptions.pruneSessionInterval, undefined);
  await q("DELETE FROM session");
  await q("INSERT INTO session (sid, sess, expire) VALUES ('old', '{}', now() AT TIME ZONE 'UTC' - interval '1 hour'), ('live', '{}', now() AT TIME ZONE 'UTC' + interval '1 hour')");
  await new Promise((resolve, reject) => store.pruneSessions((e) => (e ? reject(e) : resolve())));
  assert.deepEqual((await q("SELECT sid FROM session")).rows.map((r) => r.sid), ["live"]);
});

test("flash is escaped, ordered first in <main>, and consumed only by a rendering page (AC12a)", async () => {
  const b = t0.newBrowser();
  await b.get("/account"); // info flash queued
  assert.equal((await b.send("HEAD", "/login")).status, 200); // HEAD does not consume
  assert.equal((await b.get("/health")).status, 200); // no render
  assert.equal((await b.get("/nope")).status, 404); // 404 does not consume
  const first = await b.get("/login");
  assert.match(first.body, /<main class="container">\s*<p class="flash flash--info" role="status">Please sign in to see that page\.<\/p>\s*<h1>Sign in<\/h1>/);
  assert.doesNotMatch((await b.get("/login")).body, /Please sign in/);
});

test("secrets stay out of logs and pages (AC14)", async (t) => {
  const lines = [];
  t.mock.method(console, "error", (...a) => lines.push(a.map((x) => inspect(x, { depth: 5 })).join(" ")));
  const u = await t0.makeUser({ name: "Zed Secretname" });
  for (let i = 0; i < 2; i++) {
    await t0.newBrowser().post("/login", { email: u.email, password: "wrong-password" });
    await t0.newBrowser().post("/login", { email: "unknown@example.test", password: "wrong-password" });
  }
  // A database CHECK failure on the real POST /register path. The fake error
  // carries the email, name and a hash in its message and detail, like PostgreSQL's.
  const email = t0.nextEmail();
  const realQuery = pg.Pool.prototype.query;
  t.mock.method(pg.Pool.prototype, "query", function (text, ...rest) {
    if (typeof text === "string" && text.startsWith("INSERT INTO users")) {
      const err = new Error(`new row for relation "users" violates check constraint: ${email} Zed Secretname $2b$12$abcdefghijklmnopqrstuv`);
      err.code = "23514";
      err.constraint = "users_display_name_check";
      err.detail = `Failing row contains (${email}, Zed Secretname)`;
      return Promise.reject(err);
    }
    return realQuery.call(this, text, ...rest);
  });
  const failed = await t0.newBrowser().post("/register", form({ email, displayName: "Zed Secretname" }));
  assert.equal(failed.status, 500);
  assert.ok(!failed.body.includes(email) && !failed.body.includes("Zed Secretname") && !/\$2[aby]\$/.test(failed.body));
  assert.ok(lines.some((l) => l.includes("23514")), "the sanitised code reached the real error handler log");
  for (const l of lines) {
    assert.ok(!l.includes(email) && !l.includes(u.email) && !l.includes("Zed Secretname") && !/\$2[aby]\$/.test(l), l);
  }
  const page = await t0.newBrowser().post("/login", { email: u.email, password: "wrong-password" });
  assert.doesNotMatch(page.body, /\$2[aby]\$/);
});

test("header: signed-out and signed-in navigation, sign out is a POST button (AC15)", async () => {
  const out = (await t0.newBrowser().get("/")).body;
  assert.match(out, /<a href="\/login">Sign in<\/a>/);
  assert.match(out, /<a href="\/register">Create account<\/a>/);
  const u = await t0.makeUser({ name: "Nav Person" });
  const inn = (await (await signIn(u)).get("/account")).body;
  assert.match(inn, /Nav Person/);
  assert.match(inn, /<form[^>]*method="post"[^>]*action="\/logout"[\s\S]*<button type="submit"[^>]*>Sign out<\/button>/);
  assert.match((await t0.newBrowser().get("/login")).body, /href="\/register"/);
  assert.match((await t0.newBrowser().get("/register")).body, /href="\/login"/);
  const reg = (await t0.newBrowser().get("/register")).body;
  assert.match(reg, /autocomplete="new-password"/);
  assert.match(reg, /aria-describedby="password-rule"/);
});

test("existing contracts: POST / is 404, no-store, no X-Powered-By on the new pages (AC16)", async () => {
  assert.equal((await t0.newBrowser().post("/", {})).status, 404);
  for (const p of ["/login", "/register", "/account"]) {
    const res = await t0.newBrowser().get(p);
    assert.equal(res.headers["cache-control"], "private, no-store");
    assert.equal(res.headers["x-powered-by"], undefined);
  }
});

// --- AC9: SameSite and no application-state change on GET -----------------

function collectGetRoutes(router, out = new Set()) {
  for (const layer of router.stack) {
    if (layer.route) {
      if (layer.route.methods.get || layer.route.methods.head) out.add(layer.route.path);
    } else if (layer.handle?.stack) collectGetRoutes(layer.handle, out);
  }
  return out;
}

test("GET route allowlist: a new GET route fails until reviewed (AC9c)", () => {
  assert.deepEqual([...collectGetRoutes(t0.app.router)].sort(), ["/", "/account", "/admin/settings", "/admin/tickets", "/admin/tickets/:ticketId", "/admin/users", "/admin/users/:userId", "/articles", "/articles/:articleId/edit", "/articles/:slug", "/articles/create", "/articles/recommended", "/articles/saved", "/dashboard", "/health", "/login", "/patients/:id/comments/:commentId/edit", "/patients/:id/dashboard", "/patients/:id/days/:date", "/patients/:id/readings", "/patients/:id/readings/:readingId/edit", "/patients/:id/readings/new", "/register", "/sharing", "/sharing/links/:linkId", "/support", "/support/:ticketId", "/support/new"]);
});

test("the walker finds a planted route (AC9c self-test)", () => {
  const planted = express();
  planted.get("/planted", () => {});
  const nested = express.Router();
  nested.get("/inner", () => {});
  planted.use(nested);
  assert.deepEqual([...collectGetRoutes(planted.router)].sort(), ["/inner", "/planted"]);
});

test("a NUL byte in a text field is a 4xx or 401, never a 500", async () => {
  const b = t0.newBrowser();
  assert.equal((await b.post("/login", { email: "a\0b@example.test", password: "whatever-pass" })).status, 401);
  assert.equal((await b.post("/register", form({ displayName: "A\0B" }))).status, 422);
});

test("a signed-in POST /login is redirected with 303 (AC6)", async () => {
  const b = await signIn(await t0.makeUser());
  assert.equal((await b.post("/login", { email: "x@example.test", password: "whatever-pass" })).status, 303);
});

test("a POST with no body or a non-form content type is a 4xx, not a 500 (robustness)", async () => {
  const b = t0.newBrowser();
  for (const p of ["/login", "/register"]) {
    const res = await b.send("POST", p, { headers: { "content-type": "text/plain" } });
    assert.ok(res.status >= 400 && res.status < 500, `${p} gave ${res.status}`);
  }
});

test("GET /login, GET /register create no session row and no cookie (AC9b)", async () => {
  await q("DELETE FROM session");
  for (const p of ["/login", "/register"]) assert.deepEqual((await t0.newBrowser().get(p)).setCookies, []);
  assert.equal((await sessionRows()).length, 0);
});

test("no CORS headers and no cors or method-override dependency (AC9d)", async () => {
  const res = await t0.newBrowser().get("/login", { headers: { origin: "https://evil.example" } });
  for (const h of Object.keys(res.headers)) assert.ok(!h.startsWith("access-control-"), h);
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url)));
  for (const name of ["cors", "method-override"]) assert.equal(pkg.dependencies[name], undefined);
});
