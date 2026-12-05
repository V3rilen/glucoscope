// T-018: xDrip+ uploads at POST /api/v1/entries and the upload secret on /account.
// Real app, real glucoscope_test database. Synthetic readings only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { inspect } from "node:util";
import pg from "pg";
import { startAuthApp, PASSWORD } from "./helpers/authApp.js";

let t0;
before(async () => { t0 = await startAuthApp(); });
after(async () => { await t0?.close(); });

const q = (sql, params) => t0.client.query(sql, params);
const sha1 = (s) => crypto.createHash("sha1").update(s).digest("hex");
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const NOW = Date.now();
const entry = (o = {}) => ({ type: "sgv", sgv: 120, date: NOW - 300000, direction: "Flat", device: "xDrip-Test", noise: 1, ...o });

async function signIn(user) {
  const b = t0.newBrowser();
  assert.equal((await b.post("/login", { email: user.email, password: PASSWORD })).status, 303);
  return b;
}
const versionOf = (page) => page.match(/name="version" value="(\d+)"/)[1];
// Presses Create/Replace on a freshly loaded /account. Returns the reply and the shown secret.
async function pressCreate(b, headers) {
  const version = versionOf((await b.get("/account")).body);
  const res = await b.post("/account/upload-secret", { version }, { headers });
  return { res, version, secret: res.body.match(/https:\/\/([0-9a-f]{32})@/)?.[1] };
}
async function userWithSecret() {
  const u = await t0.makeUser();
  const b = await signIn(u);
  const { secret } = await pressCreate(b);
  return { ...u, b, secret, header: sha1(secret) };
}
const upload = (header, body, headers = {}) => t0.server.request("POST", "/api/v1/entries", {
  headers: { ...(header ? { "api-secret": header } : {}), "content-type": "application/json", ...headers },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const json = (res) => JSON.parse(res.body);
const storedHash = async (id) => (await q("SELECT upload_secret_hash FROM users WHERE id = $1", [id])).rows[0].upload_secret_hash;
const captureLogs = (t) => {
  const lines = [];
  const push = (...a) => lines.push(a.map((x) => (typeof x === "string" ? x : inspect(x, { depth: 5 }))).join(" "));
  t.mock.method(console, "log", push);
  t.mock.method(console, "error", push);
  return lines;
};
function failQuery(t, prefix, code = "23514") {
  const real = pg.Pool.prototype.query;
  let fired = 0;
  t.mock.method(pg.Pool.prototype, "query", function (text, ...rest) {
    if (typeof text === "string" && text.trim().startsWith(prefix)) {
      fired += 1;
      const err = new Error("SENTINEL-MESSAGE failing row");
      err.code = code;
      err.detail = "SENTINEL-DETAIL";
      return Promise.reject(err);
    }
    return real.call(this, text, ...rest);
  });
  return () => fired;
}

test("AC2 creating a secret shows the address once and stores only SHA-256 of SHA-1", async (t) => {
  const logs = captureLogs(t);
  const u = await t0.makeUser({ name: "Uma Uploader" });
  const b = await signIn(u);
  const { res, secret } = await pressCreate(b);
  assert.equal(res.status, 200);
  assert.match(secret, /^[0-9a-f]{32}$/);
  assert.equal(await storedHash(u.id), sha256(sha1(secret)));
  const body = res.body;
  assert.match(body, /<title>Your xDrip\+ upload address \|/);
  assert.match(body, /<h1>Your xDrip\+ upload address<\/h1>/);
  assert.ok(body.includes(`This address uploads readings to the account Uma Uploader (${u.email}).`));
  assert.ok(body.includes("Copy this address into xDrip+ now. It is shown only once. If you lose it, replace it on your account page."));
  assert.match(body, new RegExp(`xDrip\\+ Base URL</strong></p>\\s*<p><code class="secret">https://${secret}@127\\.0\\.0\\.1:\\d+/api/v1/</code>`));
  for (const step of ["In xDrip+, open Settings → Cloud Upload → Nightscout Sync (REST-API).", "Turn on Enabled.", "Paste the address into Base URL.", "Turn off uploading treatments and device status."]) {
    assert.ok(body.includes(`<li>${step}</li>`), step);
  }
  assert.ok(body.includes("This address must be one your phone can reach. If it shows localhost or YOUR-SITE, replace that part with your site's public address before pasting it into xDrip+. Keep the rest unchanged."));
  assert.match(body, /<a href="\/account">Done, back to your account<\/a>/);
  assert.doesNotMatch(body, new RegExp(`<a[^>]*>[^<]*${secret}|<title>[^<]*${secret}`));

  // Nowhere else: not in users, the session table or the logs.
  const dump = JSON.stringify((await q("SELECT u.*, (SELECT json_agg(sess) FROM session) AS s FROM users u")).rows);
  for (const v of [secret, sha1(secret)]) {
    assert.ok(!dump.includes(v));
    for (const l of logs) assert.ok(!l.includes(v), l);
  }
  assert.doesNotMatch((await b.get("/account")).body, new RegExp(secret));

  // Replacing revokes the old secret.
  assert.equal((await upload(sha1(secret), [entry()])).status, 200);
  const second = await pressCreate(b);
  assert.notEqual(second.secret, secret);
  assert.equal((await upload(sha1(secret), [entry()])).status, 401);
  assert.equal((await upload(sha1(second.secret), [entry({ date: NOW - 1 })])).status, 200);
});

test("AC2 signed out → 303 /login; a bad Host shows YOUR-SITE", async () => {
  const out = await t0.newBrowser().post("/account/upload-secret", { version: "1" });
  assert.equal(out.status, 303);
  assert.equal(out.headers.location, "/login");
  const b = await signIn(await t0.makeUser());
  const { res } = await pressCreate(b, { host: "evil.example/x" });
  assert.match(res.body, /https:\/\/[0-9a-f]{32}@YOUR-SITE\/api\/v1\//);
});

test("AC3 a reloaded or non-numeric version gets 409 and changes nothing", async (t) => {
  const u = await t0.makeUser();
  const b = await signIn(u);
  const { version } = await pressCreate(b);
  const hash = await storedHash(u.id);
  const reload = await b.post("/account/upload-secret", { version });
  assert.equal(reload.status, 409);
  assert.match(reload.body, /<h1>Upload secret already created<\/h1>/);
  assert.ok(reload.body.includes("Your upload secret was already created. It can't be shown again. If you didn't copy the address, <a href=\"/account\">replace it on your account page</a>."));
  assert.equal(await storedHash(u.id), hash);
  const spy = t.mock.method(pg.Pool.prototype, "query");
  const bad = await b.post("/account/upload-secret", { version: "12abc" });
  assert.equal(bad.status, 409);
  assert.ok(!spy.mock.calls.some((c) => String(c.arguments[0]).startsWith("UPDATE users SET upload_secret_hash")));
});

test("AC4 /account shows both states with the exact copy", async () => {
  const b = await signIn(await t0.makeUser());
  const before = (await b.get("/account")).body;
  assert.match(before, /<h2>xDrip\+ uploads<\/h2>/);
  assert.ok(before.includes("Status: not set up. Create an upload secret so xDrip+ on your phone can send readings to Glucoscope."));
  assert.match(before, /<button type="submit">Create upload secret<\/button>/);
  await pressCreate(b);
  const after = (await b.get("/account")).body;
  assert.ok(after.includes("Status: an upload secret is active."));
  assert.match(after, /<details>\s*<summary>Replace upload secret<\/summary>\s*<p id="replace-hint" class="hint">Replacing it stops uploads until you enter the new address in xDrip\+\.<\/p>[\s\S]*<button type="submit" aria-describedby="replace-hint">Yes, replace it<\/button>[\s\S]*<\/details>/);
  assert.doesNotMatch(after, /Create upload secret/);
});

test("AC5 AC6 a valid upload stores exact readings once; resends and in-batch repeats count as duplicates", async (t) => {
  const logs = captureLogs(t);
  const u = await userWithSecret();
  const A = entry({ date: 1764936000123 }), B = entry({ date: 1764936300456, sgv: 130, direction: "FortyFiveUp" });
  const first = await upload(u.header.toUpperCase(), [B, { type: "mbg" }, A]);
  assert.equal(first.status, 200);
  assert.deepEqual(json(first), { inserted: 2, duplicates: 0, skipped: 1 });
  const rows = (await q("SELECT user_id, source, mgdl, direction, device, noise, (extract(epoch FROM reading_time) * 1000)::bigint AS ms FROM glucose_readings WHERE user_id = $1 ORDER BY reading_time", [u.id])).rows;
  assert.deepEqual(rows, [
    { user_id: u.id, source: "cgm", mgdl: 120, direction: "Flat", device: "xDrip-Test", noise: 1, ms: "1764936000123" },
    { user_id: u.id, source: "cgm", mgdl: 130, direction: "FortyFiveUp", device: "xDrip-Test", noise: 1, ms: "1764936300456" },
  ]);
  assert.deepEqual(json(await upload(u.header, [A, B])), { inserted: 0, duplicates: 2, skipped: 0 });
  const C = entry({ date: 1764936600000 });
  assert.deepEqual(json(await upload(u.header, [C, C])), { inserted: 1, duplicates: 1, skipped: 0 });
  assert.ok(logs.includes(`xdrip upload user=${u.id} inserted=2 duplicates=0 skipped=1`), logs.join("\n"));
});

test("AC7 a NUL in device is stored as NULL and the batch still succeeds", async () => {
  const u = await userWithSecret();
  const res = await upload(u.header, [entry({ date: NOW - 10, device: "bad\u0000dev" }), entry({ date: NOW - 20 })]);
  assert.deepEqual(json(res), { inserted: 2, duplicates: 0, skipped: 0 });
  const rows = (await q("SELECT device FROM glucose_readings WHERE user_id = $1 ORDER BY reading_time", [u.id])).rows;
  assert.deepEqual(rows.map((r) => r.device), ["xDrip-Test", null]);
});

test("AC8 every bad secret gets the same 401, and a malformed one runs no query", async (t) => {
  const inactive = await userWithSecret();
  await q("UPDATE users SET is_active = false WHERE id = $1", [inactive.id]);
  const spy = t.mock.method(pg.Pool.prototype, "query");
  for (const h of [undefined, "abc", "g".repeat(40), "a".repeat(41)]) {
    const res = await upload(h, [entry()]);
    assert.equal(res.status, 401);
    assert.deepEqual(json(res), { error: "unauthorized" });
  }
  assert.equal(spy.mock.callCount(), 0);
  for (const h of [sha1("unknown"), inactive.header]) {
    assert.deepEqual([(await upload(h, [entry()])).status, (await upload(h, [entry()])).body], [401, '{"error":"unauthorized"}']);
  }
});

test("AC9 the secret is checked before any body is parsed; parser errors are JSON", async () => {
  const u = await userWithSecret();
  const big = JSON.stringify([{ pad: "x".repeat(2 * 1024 * 1024) }]);
  for (const [body, type] of [[big, "application/json"], ["a=1", "application/x-www-form-urlencoded"], ["{bad", "application/json"]]) {
    const res = await upload(undefined, body, { "content-type": type });
    assert.deepEqual([res.status, res.body], [401, '{"error":"unauthorized"}']);
  }
  const cases = [
    ["a=1", "application/x-www-form-urlencoded", 400, "expected a JSON array of entries"],
    ["[]", "text/plain", 400, "expected a JSON array of entries"],
    ['"x"', "application/json", 400, "invalid JSON"],
    ["{bad", "application/json", 400, "invalid JSON"],
    [big, "application/json", 413, "request too large"],
    ["[]", "application/json; charset=koi8-r", 415, "unsupported content"],
  ];
  for (const [body, type, status, error] of cases) {
    const res = await upload(u.header, body, { "content-type": type });
    assert.deepEqual([res.status, json(res)], [status, { error }], `${type} ${body.slice(0, 10)}`);
  }
  for (const method of ["GET", "OPTIONS"]) {
    const res = await t0.server.request(method, "/api/v1/entries", { headers: { "api-secret": u.header } });
    assert.deepEqual([res.status, json(res)], [404, { error: "not found" }], method);
  }
});

test("AC10 API replies are no-store JSON, set no cookie, and ignore the session", async () => {
  const u = await userWithSecret();
  const cookie = u.b.jar.cookie;
  const sessions = (await q("SELECT count(*)::int AS n FROM session")).rows[0].n;
  const replies = [
    await upload(u.header, [entry({ date: NOW - 30 })]),
    await upload(undefined, [entry()], { cookie }),
    await upload(u.header, "{bad"),
    await t0.server.request("GET", "/api/v1/nope"),
  ];
  assert.equal(replies[1].status, 401, "a session cookie alone never authenticates");
  for (const res of replies) {
    assert.equal(res.headers["cache-control"], "private, no-store");
    assert.match(res.headers["content-type"], /^application\/json/);
    assert.equal(res.headers["set-cookie"], undefined);
    assert.equal(Object.keys(res.headers).some((h) => h.startsWith("access-control-")), false);
  }
  assert.equal((await q("SELECT count(*)::int AS n FROM session")).rows[0].n, sessions);
});

test("AC11 logs carry codes and counts only, never row values, bodies or query strings", async (t) => {
  const logs = captureLogs(t);
  const u = await userWithSecret();
  const b = await signIn(u);

  const insertFired = failQuery(t, "INSERT INTO glucose_readings");
  const failed = await upload(u.header, [entry({ date: NOW - 40 })]);
  assert.deepEqual([failed.status, json(failed)], [500, { error: "server error" }]);
  assert.equal(insertFired(), 1);
  t.mock.restoreAll();
  const logs2 = captureLogs(t);

  const lookupFired = failQuery(t, "SELECT id FROM users WHERE upload_secret_hash", "57P01");
  const lookup = await upload(u.header, [entry()]);
  assert.deepEqual([lookup.status, json(lookup)], [500, { error: "server error" }]);
  assert.equal(lookupFired(), 1);
  t.mock.restoreAll(); // each failQuery wraps the current query, so undo one before the next
  const logs2b = captureLogs(t);

  const replaceFired = failQuery(t, "UPDATE users SET upload_secret_hash");
  const version = versionOf((await b.get("/account")).body);
  const page = await b.post("/account/upload-secret", { version });
  assert.equal(page.status, 500);
  assert.equal(replaceFired(), 1);
  assert.ok(!page.body.includes("SENTINEL"));

  t.mock.restoreAll();
  const logs3 = captureLogs(t);
  const badJson = await upload(u.header, '[{"type":"sgv","note":"SENTINEL-BODY"', { "content-type": "application/json" });
  assert.deepEqual([badJson.status, json(badJson)], [400, { error: "invalid JSON" }], "the parser ran");
  await t0.server.request("GET", "/api/v1/treatments?token=SENTINEL-QUERY");

  const all = [...logs, ...logs2, ...logs2b, ...logs3];
  assert.ok(all.some((l) => l.includes("upload secret write failed (23514)")));
  assert.ok(all.some((l) => l.includes("api error") && l.includes("23514")), all.join("\n"));
  assert.ok(all.some((l) => l.includes("api error") && l.includes("57P01")));
  assert.ok(all.some((l) => l === 'api 404 GET "/api/v1/treatments"'));
  for (const l of all) assert.ok(!l.includes("SENTINEL"), l);
});
