// waitForDatabase against a real PostgreSQL. Each case imports a fresh copy of
// db.js (query-string tag) with DATABASE_URL set for that copy only. The mocked
// cases (every permanent code, no cause, retries) are in test/db.test.js.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { guardedTestUrl } from "./helpers/testDb.js";

let testUrl;
before(async () => { testUrl = await guardedTestUrl(); });

async function importDb(url, tag) {
  const previous = process.env.DATABASE_URL;
  if (url === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = url;
  try { return await import(`../src/models/db.js?${tag}`); }
  finally { if (previous === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previous; }
}
function withUrl(change) { const url = new URL(testUrl); change(url); return url.toString(); }

test("waitForDatabase succeeds against the test database", async () => {
  const db = await importDb(testUrl, "success");
  await db.waitForDatabase({ attempts: 1, delayMs: 0 });
});

for (const [code, change] of [
  ["28P01", (url) => { url.password = "wrong-password-sentinel"; }],
  ["3D000", (url) => { url.pathname = "/glucoscope_missing"; }],
]) {
  test(`waitForDatabase fails fast on ${code} without retrying`, async () => {
    const db = await importDb(withUrl(change), `fast-${code}`);
    const started = Date.now();
    // Retrying would wait 5 s before the second attempt.
    await assert.rejects(db.waitForDatabase({ attempts: 3, delayMs: 5000 }), (err) => {
      assert.ok(err instanceof db.DatabaseStartupError);
      assert.match(err.message, new RegExp(`\\(${code}\\)\\. Next: check DATABASE_URL and APP_DB_PASSWORD in \\.env`));
      assert.equal(err.cause, undefined);
      assert.doesNotMatch(err.message, /wrong-password-sentinel|postgres:\/\//);
      return true;
    });
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  });
}

test("waitForDatabase retries a refused connection and names the next step after the last attempt", async (t) => {
  t.mock.method(console, "log", () => {});
  const db = await importDb("postgres://glucoscope_app:x@127.0.0.1:1/glucoscope_test", "retry");
  await assert.rejects(db.waitForDatabase({ attempts: 2, delayMs: 0 }), /after 2 attempts \(ECONNREFUSED\)\. Next: start the database with npm run db:up/);
});

test("waitForDatabase fails fast on an unset URL", async () => {
  const db = await importDb(undefined, "unset");
  await assert.rejects(db.waitForDatabase({ attempts: 3, delayMs: 5000 }), /DATABASE_URL is not set\. Next: copy \.env\.example to \.env/);
});
