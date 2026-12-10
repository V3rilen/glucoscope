// T-027: admin site settings, R56 and R57. Real app, real glucoscope_test database, synthetic rows.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startAuthApp, PASSWORD } from "./helpers/authApp.js";

let t0;
before(async () => { t0 = await startAuthApp(); });
after(async () => { await t0?.close(); });

const q = (sql, params) => t0.client.query(sql, params);
const SELECT = "SELECT default_units, default_target_low, default_target_high, urgent_low, urgent_high, registration_open FROM site_settings";
const DEFAULTS = { default_units: "mgdl", default_target_low: 70, default_target_high: 180, urgent_low: 54, urgent_high: 250, registration_open: true };
// Every test restores all six values so later files see the seeded defaults.
afterEach(async () => {
  await q(
    "UPDATE site_settings SET default_units=$1, default_target_low=$2, default_target_high=$3, urgent_low=$4, urgent_high=$5, registration_open=$6 WHERE id = 1",
    Object.values(DEFAULTS),
  );
});

const stored = async () => (await q(SELECT)).rows[0];
const signIn = async (user) => {
  const b = t0.newBrowser();
  assert.equal((await b.post("/login", { email: user.email, password: PASSWORD })).status, 303);
  return b;
};
const adminBrowser = async () => signIn(await t0.makeUser({ role: "admin" }));
// A valid submission; registration_open is a checkbox, so it is only sent when on.
const valid = (o = {}) => ({ default_units: "mgdl", default_target_low: "80", default_target_high: "160", urgent_low: "60", urgent_high: "240", registration_open: "on", ...o });
const without = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

test("AC1 an admin sees the form filled with the stored values and the nav marks the page", async () => {
  await q("UPDATE site_settings SET default_units='mmol', default_target_low=75, default_target_high=170, urgent_low=55, urgent_high=260, registration_open=false WHERE id = 1");
  const res = await (await adminBrowser()).get("/admin/settings");
  assert.equal(res.status, 200);
  assert.match(res.body, /<h1>Site settings<\/h1>/);
  assert.match(res.body, /name="default_target_low"[^>]*value="75"/);
  assert.match(res.body, /name="default_target_high"[^>]*value="170"/);
  assert.match(res.body, /name="urgent_low"[^>]*value="55"/);
  assert.match(res.body, /name="urgent_high"[^>]*value="260"/);
  assert.match(res.body, /value="mmol" checked/);
  assert.doesNotMatch(res.body, /name="registration_open"[^>]* checked/);
  assert.match(res.body, /href="\/admin\/settings" aria-current="page"/);
  assert.match(res.body, /<div class="field field--check">/);
  assert.match(res.body, /Allow new people to create accounts/);
  assert.match(res.body, /<a href="\/admin\/users">Cancel<\/a>/);
  assert.match(res.body, /<legend>Default units<\/legend>/);
  for (const label of ["Target low (mg/dL)", "Target high (mg/dL)", "Urgent low (mg/dL)", "Urgent high (mg/dL)"]) {
    assert.ok(res.body.includes(`>${label}</label>`), label);
  }
});

test("AC2 a valid save updates the row, flashes the fixed copy and is idempotent", async () => {
  const b = await adminBrowser();
  const stamp = (await q("SELECT updated_at FROM site_settings")).rows[0].updated_at;
  const res = await b.post("/admin/settings", valid({ default_units: "mmol" }));
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, "/admin/settings");
  assert.deepEqual(await stored(), { default_units: "mmol", default_target_low: 80, default_target_high: 160, urgent_low: 60, urgent_high: 240, registration_open: true });
  assert.match((await b.get("/admin/settings")).body, /<p class="flash flash--success" role="status">Site settings saved\.<\/p>/);
  assert.equal((await b.post("/admin/settings", valid({ default_units: "mmol" }))).status, 303);
  assert.equal((await q("SELECT count(*)::int n FROM site_settings")).rows[0].n, 1);
  assert.ok((await q("SELECT updated_at FROM site_settings")).rows[0].updated_at > stamp, "the trigger advances updated_at");
});

test("AC2 an unchecked registration box saves false; only exactly 'on' is true", async () => {
  const b = await adminBrowser();
  assert.equal((await b.post("/admin/settings", without(valid(), "registration_open"))).status, 303);
  assert.equal((await stored()).registration_open, false);
  assert.equal((await b.post("/admin/settings", valid())).status, 303);
  assert.equal((await stored()).registration_open, true);
  for (const bad of ["true", "1", "off", ""]) {
    const res = await b.post("/admin/settings", valid({ registration_open: bad }));
    assert.equal(res.status, 422, bad);
  }
  assert.equal((await stored()).registration_open, true);
});

const INVALID = {
  "non-integer": { default_target_low: "7x" },
  "decimal": { default_target_low: "70.5" },
  "plus sign": { default_target_high: "+180" },
  "padded": { urgent_low: " 54" },
  "empty": { urgent_high: "" },
  "four digits": { urgent_high: "1000" },
  "target low below range": { default_target_low: "39" },
  "target low above range": { default_target_low: "301", default_target_high: "310" },
  "target high above range": { default_target_high: "401", urgent_high: "450" },
  "urgent low below range": { urgent_low: "19" },
  "urgent high above range": { urgent_high: "601" },
  "urgent low not below target low": { urgent_low: "80" },
  "target low not below target high": { default_target_low: "180" },
  "target high not below urgent high": { default_target_high: "250" },
  "bad units": { default_units: "mg" },
};

test("AC3 every invalid class is a 422 with the form kept, an error summary, and nothing stored", async () => {
  const b = await adminBrowser();
  for (const [name, change] of Object.entries(INVALID)) {
    const res = await b.post("/admin/settings", valid(change));
    assert.equal(res.status, 422, name);
    assert.match(res.body, /class="error-summary"/, name);
    assert.match(res.body, /<title>Error: Site settings/, name);
    assert.deepEqual(await stored(), DEFAULTS, name);
  }
  const res = await b.post("/admin/settings", valid({ default_target_low: "7x" }));
  assert.match(res.body, /name="default_target_low"[^>]*value="7x"/);
  assert.match(res.body, /href="#default_target_low">Target low must be a whole number of mg\/dL from 40 to 300\./);
  assert.match(res.body, /id="default_target_low-error"/);
  assert.match(res.body, /name="default_target_low"[^>]*aria-invalid="true" aria-describedby="default_target_low-error"/);
  assert.match(res.body, /class="error-summary" role="alert" tabindex="-1"/);
  assert.match(res.body, /name="default_target_high"[^>]*value="160"/);
});

test("AC3 a repeated field is a 422 and nothing is stored", async () => {
  const b = await adminBrowser();
  const pairs = (extra) => [...Object.entries(valid()), ...extra];
  for (const extra of [[["default_target_low", "90"]], [["default_units", "mmol"]], [["registration_open", "on"]]]) {
    const res = await b.send("POST", "/admin/settings", { form: pairs(extra) });
    assert.equal(res.status, 422, JSON.stringify(extra));
  }
  assert.deepEqual(await stored(), DEFAULTS);
});

test("AC3 the boundary values the app accepts do not trip a database CHECK", async () => {
  const b = await adminBrowser();
  const res = await b.post("/admin/settings", {
    default_units: "mmol", default_target_low: "40", default_target_high: "300", urgent_low: "20", urgent_high: "301", registration_open: "on",
  });
  assert.equal(res.status, 303);
  const hi = await b.post("/admin/settings", {
    default_units: "mgdl", default_target_low: "299", default_target_high: "400", urgent_low: "298", urgent_high: "600", registration_open: "on",
  });
  assert.equal(hi.status, 303);
  assert.equal((await stored()).urgent_high, 600);
});

test("AC4 signed-out, user and clinician are refused on both routes before validation, and nothing changes", async () => {
  const invalid = valid({ default_target_low: "7x" });
  const signedOut = t0.newBrowser();
  assert.equal((await signedOut.get("/admin/settings")).status, 302);
  assert.equal((await signedOut.get("/admin/settings")).headers.location, "/login");
  for (const form of [valid({ registration_open: "on", default_target_low: "90" }), invalid]) {
    const post = await t0.newBrowser().post("/admin/settings", form);
    assert.equal(post.status, 303);
    assert.equal(post.headers.location, "/login");
    assert.deepEqual(await stored(), DEFAULTS);
  }
  for (const role of ["user", "clinician"]) {
    const b = await signIn(await t0.makeUser({ role }));
    assert.equal((await b.get("/admin/settings")).status, 403, role);
    for (const form of [valid({ default_target_low: "90" }), invalid]) {
      assert.equal((await b.post("/admin/settings", form)).status, 403, role);
      assert.deepEqual(await stored(), DEFAULTS, role);
    }
  }
});

test("AC5 closing registration refuses GET and POST /register, and opening it again works", async () => {
  const b = await adminBrowser();
  assert.equal((await b.post("/admin/settings", without(valid(), "registration_open"))).status, 303);
  const users = async () => (await q("SELECT count(*)::int n FROM users")).rows[0].n;
  const n = await users();
  assert.match((await t0.newBrowser().get("/register")).body, /Registration is closed\./);
  const attempt = () => t0.newBrowser().post("/register", { email: t0.nextEmail(), displayName: "New Person", password: PASSWORD, confirmPassword: PASSWORD });
  assert.equal((await attempt()).status, 403);
  assert.equal(await users(), n);
  assert.equal((await b.post("/admin/settings", valid())).status, 303);
  assert.equal((await attempt()).status, 303);
  assert.equal(await users(), n + 1);
});

test("AC5 new default range reaches users with no personal range, not users with their own", async () => {
  const { getPatientSettings } = await import("../src/models/dashboardModel.js");
  const plain = await t0.makeUser();
  const own = await t0.makeUser();
  await q("UPDATE users SET target_low = 90, target_high = 150 WHERE id = $1", [own.id]);
  const b = await adminBrowser();
  assert.equal((await b.post("/admin/settings", valid({ default_target_low: "85", default_target_high: "165" }))).status, 303);
  const a = await getPatientSettings(plain.id);
  assert.deepEqual([a.low, a.high], [85, 165]);
  const c = await getPatientSettings(own.id);
  assert.deepEqual([c.low, c.high], [90, 150]);
});

test("a missing site_settings row fails closed on GET and POST: 500, no insert, no success flash", async (t) => {
  t.mock.method(console, "error", () => {});
  const b = await adminBrowser();
  await q("DELETE FROM site_settings");
  try {
    const get = await b.get("/admin/settings");
    assert.equal(get.status, 500);
    assert.match(get.body, /Site settings are missing\. Run the database seed, then reload\./);
    const post = await b.post("/admin/settings", valid());
    assert.equal(post.status, 500);
    assert.equal((await q("SELECT count(*)::int n FROM site_settings")).rows[0].n, 0);
    assert.doesNotMatch((await b.get("/admin/users")).body, /Site settings saved\./);
  } finally {
    await q("INSERT INTO site_settings (id) VALUES (1)");
  }
});
