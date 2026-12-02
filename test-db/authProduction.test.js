// The session cookie in production: Secure only behind the proxy header (AC8).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startAuthApp, PASSWORD } from "./helpers/authApp.js";

let t0;
before(async () => { t0 = await startAuthApp({ nodeEnv: "production" }); });
after(async () => { await t0?.close(); });

test("with X-Forwarded-Proto: https the cookie is Secure; without it no cookie is sent (AC8)", async () => {
  const u = await t0.makeUser();
  const b = t0.newBrowser();
  const plain = await b.post("/login", { email: u.email, password: PASSWORD });
  assert.deepEqual(plain.setCookies.filter((c) => c.startsWith("glucoscope.sid")), []);
  const https = await b.post("/login", { email: u.email, password: PASSWORD }, { headers: { "x-forwarded-proto": "https" } });
  const c = https.setCookies.find((x) => x.startsWith("glucoscope.sid="));
  assert.match(c, /Secure/i);
  assert.match(c, /HttpOnly/i);
  assert.match(c, /SameSite=Lax/i);
});
