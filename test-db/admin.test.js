// T-017: requireRole and admin user management, R24–R30. Real app, real glucoscope_test database, synthetic rows.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { startAuthApp, PASSWORD } from "./helpers/authApp.js";

let t0;
before(async () => { t0 = await startAuthApp(); });
after(async () => { await t0?.close(); });

const q = (sql, params) => t0.client.query(sql, params);
const sha1 = (s) => crypto.createHash("sha1").update(s).digest("hex");
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

async function signIn(user) {
  const b = t0.newBrowser();
  assert.equal((await b.post("/login", { email: user.email, password: PASSWORD })).status, 303);
  return b;
}
const userPage = (u) => `/admin/users/${u.id}`;
const row = async (id) =>
  (await q("SELECT u.is_active, r.name AS role, u.upload_secret_hash FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1", [id])).rows[0] ?? null;
// Gives the user an upload secret and returns the header xDrip+ would send.
async function giveSecret(u) {
  const secret = crypto.randomBytes(16).toString("hex");
  await q("UPDATE users SET upload_secret_hash = $2 WHERE id = $1", [u.id, sha256(sha1(secret))]);
  return sha1(secret);
}
const upload = (header) => t0.server.request("POST", "/api/v1/entries", {
  headers: { "api-secret": header, "content-type": "application/json" },
  body: JSON.stringify([{ type: "sgv", sgv: 120, date: Date.now() - 300000 }]),
});
// Every admin route, for a target id.
const routes = (id) => [
  ["GET", "/admin/users"],
  ["GET", `/admin/users/${id}`],
  ["POST", `/admin/users/${id}/role`, { role: "admin" }],
  ["POST", `/admin/users/${id}/disable`],
  ["POST", `/admin/users/${id}/enable`],
  ["POST", `/admin/users/${id}/upload-secret/revoke`],
  ["POST", `/admin/users/${id}/delete`],
  ["GET", "/admin/x"],
];
const send = (b, [method, path, form]) => (method === "GET" ? b.get(path) : b.post(path, form ?? {}));

test("AC1 signed out: GET redirects to sign-in with the flash, POST is 303, nothing changes", async () => {
  const target = await t0.makeUser();
  const before = await row(target.id);
  for (const r of routes(target.id)) {
    const res = await send(t0.newBrowser(), r);
    assert.equal(res.status, r[0] === "GET" ? 302 : 303, `${r[0]} ${r[1]}`);
    assert.equal(res.headers.location, "/login");
  }
  const b = t0.newBrowser();
  await b.get("/admin/users");
  assert.match((await b.get("/login")).body, /Please sign in to see that page\./);
  assert.deepEqual(await row(target.id), before);
});

test("AC2 user and clinician get the 403 on every /admin route (before any id check), nothing changes", async () => {
  const target = await t0.makeUser();
  await giveSecret(target);
  const before = await row(target.id);
  for (const role of ["user", "clinician"]) {
    const b = await signIn(await t0.makeUser({ role }));
    for (const r of [...routes(target.id), ["GET", "/admin/users/abc"]]) {
      const res = await send(b, r);
      assert.equal(res.status, 403, `${role} ${r[0]} ${r[1]}`);
      assert.match(res.body, /You don&#39;t have access to this page\. <a href="\/account">Go to your account<\/a>/);
      assert.equal(res.headers["cache-control"], "private, no-store");
    }
  }
  assert.deepEqual(await row(target.id), before);
});

test("AC3 admin sees the list and an account, with search and paging, and never health data or hashes", async () => {
  const admin = await t0.makeUser({ role: "admin" });
  const b = await signIn(admin);
  const target = await t0.makeUser({ name: "Zed Sample" });
  await giveSecret(target);
  await q("INSERT INTO glucose_readings (user_id, reading_time, mgdl, source, notes) VALUES ($1, now() - interval '1 hour', 437, 'manual', 'zz-secret-note')", [target.id]);
  const hash = (await row(target.id)).upload_secret_hash;

  const list = await b.get("/admin/users");
  assert.equal(list.status, 200);
  assert.equal(list.headers["cache-control"], "private, no-store");
  assert.match(list.body, new RegExp(`<a href="/admin/users/${target.id}">Zed Sample</a>`));
  assert.match(list.body, new RegExp(target.email));
  const one = await b.get(userPage(target));
  assert.equal(one.status, 200);
  assert.match(one.body, /<a href="\/admin\/users">Back to all users<\/a>/);
  assert.match(one.body, /xDrip\+ upload secret<\/dt><dd>Set<\/dd>/);
  assert.match(one.body, /<option value="user" selected>/);
  assert.match(one.body, new RegExp(`Delete ${target.email} and all its data\\?`));
  for (const page of [list.body, one.body]) {
    for (const bad of ["437", "zz-secret-note", "$2", hash]) assert.ok(!page.includes(bad), `page contains ${bad}`);
  }

  // Search: case-insensitive on name or email; % is literal; no match shows the empty state.
  assert.match((await b.get("/admin/users?q=zed%20SAMPLE")).body, /Zed Sample/);
  const pct = await b.get("/admin/users?q=%25");
  assert.ok(!pct.body.includes("Zed Sample"), "% must not match every account");
  assert.match(pct.body, /No accounts match "%"\. <a href="\/admin\/users">Clear search<\/a>/);

  // Paging: 26 accounts with a unique name, 25 a page, the search kept in the pager.
  for (let i = 0; i < 26; i++) await t0.makeUser({ name: `Pager-${i}` });
  const p1 = await b.get("/admin/users?q=Pager-");
  assert.equal((p1.body.match(/>Pager-\d+</g) ?? []).length, 25);
  assert.match(p1.body, /<a href="\/admin\/users\?q=Pager-&amp;page=2">Next<\/a>/);
  const p2 = await b.get("/admin/users?q=Pager-&page=2");
  assert.equal((p2.body.match(/>Pager-\d+</g) ?? []).length, 1);
  assert.match(p2.body, />Pager-0</, "oldest last");
});

test("AC4 a role change takes effect on the next request, both ways, without signing out", async () => {
  const u = await t0.makeUser();
  const b = await signIn(u);
  assert.equal((await b.get("/admin/users")).status, 403);
  await q("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'admin') WHERE id = $1", [u.id]);
  assert.equal((await b.get("/admin/users")).status, 200);
  await q("UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'user') WHERE id = $1", [u.id]);
  assert.equal((await b.get("/admin/users")).status, 403);
  assert.equal((await b.get("/account")).status, 200, "still signed in");
});

test("AC5 role, disable, enable and revoke change only the target; disabled and revoked secrets get 401", async () => {
  const b = await signIn(await t0.makeUser({ role: "admin" }));
  const target = await t0.makeUser();
  const bystander = await t0.makeUser();
  await giveSecret(bystander);
  const bystanderBefore = await row(bystander.id);
  const header = await giveSecret(target);
  const targetBrowser = await signIn(target);
  const act = async (path, form, flash) => {
    const res = await b.post(`${userPage(target)}${path}`, form ?? {});
    assert.equal(res.status, 303, path);
    assert.equal(res.headers.location, userPage(target));
    assert.match((await b.get(userPage(target))).body, new RegExp(flash));
  };

  await act("/role", { role: "clinician" }, "Role updated\\.");
  assert.equal((await row(target.id)).role, "clinician");

  await act("/disable", null, "Account disabled\\.");
  assert.equal((await row(target.id)).is_active, false);
  assert.equal((await targetBrowser.get("/account")).status, 302, "signed out on the next request");
  assert.equal((await upload(header)).status, 401);

  await act("/enable", null, "Account enabled\\.");
  assert.equal((await row(target.id)).is_active, true);
  assert.equal((await upload(header)).status, 200);

  await act("/upload-secret/revoke", null, "Upload secret revoked\\.");
  assert.equal((await row(target.id)).upload_secret_hash, null);
  assert.equal((await upload(header)).status, 401);

  assert.deepEqual(await row(bystander.id), bystanderBefore);
});

test("AC6 delete removes the account and its readings, signs the user out, and repeats harmlessly", async () => {
  const b = await signIn(await t0.makeUser({ role: "admin" }));
  const target = await t0.makeUser();
  const bystander = await t0.makeUser();
  const targetBrowser = await signIn(target);
  for (const u of [target, bystander]) {
    await q("INSERT INTO glucose_readings (user_id, reading_time, mgdl, source) VALUES ($1, now(), 100, 'cgm')", [u.id]);
  }
  const res = await b.post(`${userPage(target)}/delete`, {});
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, "/admin/users");
  assert.match((await b.get("/admin/users")).body, /Account deleted\./);
  assert.equal(await row(target.id), null);
  const count = async (id) => (await q("SELECT count(*)::int AS n FROM glucose_readings WHERE user_id = $1", [id])).rows[0].n;
  assert.equal(await count(target.id), 0);
  assert.equal(await count(bystander.id), 1);
  assert.equal((await targetBrowser.get("/account")).status, 302, "signed out on the next request");

  const again = await b.post(`${userPage(target)}/delete`, {});
  assert.equal(again.status, 303);
  assert.doesNotMatch((await b.get("/admin/users")).body, /Account deleted\./);
});

test("AC7 an admin can't change their own account: 403, nothing changed, no forms on their page", async () => {
  const admin = await t0.makeUser({ role: "admin" });
  const b = await signIn(admin);
  const before = await row(admin.id);
  for (const r of routes(admin.id).filter(([m]) => m === "POST")) {
    const res = await send(b, r);
    assert.equal(res.status, 403, r[1]);
    assert.match(res.body, /You can&#39;t change your own account here\. Ask another admin\. <a href="\/admin\/users">Back to all users<\/a>/);
  }
  assert.deepEqual(await row(admin.id), before);
  const page = await b.get(userPage(admin));
  assert.match(page.body, /You can't change your own account here\./);
  assert.doesNotMatch(page.body, /<form method="post" action="\/admin/);
});

test("AC8 malformed or unknown ids are 404; an invalid role is 400 and changes nothing", async () => {
  const b = await signIn(await t0.makeUser({ role: "admin" }));
  for (const id of ["abc", "0", "01", "2147483648", "99999999"]) {
    for (const r of routes(id).filter(([, p]) => p.includes(id))) {
      const res = await send(b, r);
      assert.equal(res.status, r[1].endsWith("/delete") && id === "99999999" ? 303 : 404, `${r[0]} ${r[1]}`);
      if (res.status === 404) assert.match(res.body, /That account doesn&#39;t exist\. <a href="\/admin\/users">Back to all users<\/a>/);
    }
  }
  const target = await t0.makeUser();
  for (const form of [{ role: "owner" }, {}, [["role", "admin"], ["role", "user"]]]) {
    const res = await b.post(`${userPage(target)}/role`, form);
    assert.equal(res.status, 400);
    assert.match(res.body, new RegExp(`<a href="/admin/users/${target.id}">Back to the account</a>`));
  }
  assert.equal((await row(target.id)).role, "user");
});

test("AC9 the header shows Admin only to admins", async () => {
  const link = /<a href="\/admin\/users">Admin<\/a>/;
  assert.match((await (await signIn(await t0.makeUser({ role: "admin" }))).get("/account")).body, link);
  for (const role of ["user", "clinician"]) {
    assert.doesNotMatch((await (await signIn(await t0.makeUser({ role }))).get("/account")).body, link);
  }
  assert.doesNotMatch((await t0.newBrowser().get("/")).body, link);
});
