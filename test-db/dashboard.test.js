// T-019: the patient dashboard, requirePatientAccess (I8) and the time-zone setting.
// Real app, real glucoscope_test database. Synthetic readings only, seeded far from every cutoff
// (15 min, 3 h, 24 h) so the server's clock and the test's clock never disagree on a boundary.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { startAuthApp, PASSWORD } from "./helpers/authApp.js";

let t0;
before(async () => { t0 = await startAuthApp(); });
after(async () => { await t0?.close(); });

const MIN = 60000;
const q = (sql, params) => t0.client.query(sql, params);
async function signIn(user) {
  const b = t0.newBrowser();
  assert.equal((await b.post("/login", { email: user.email, password: PASSWORD })).status, 303);
  return b;
}
// rows: [{ ago (ms before now, negative = future), mgdl, direction, source (default 'cgm') }]
async function seed(userId, rows) {
  const now = Date.now();
  for (const r of rows) {
    await q("INSERT INTO glucose_readings (user_id, reading_time, mgdl, source, direction) VALUES ($1, $2, $3, $4, $5)",
      [userId, new Date(now - r.ago), r.mgdl, r.source ?? "cgm", r.direction ?? null]);
  }
}
const dash = (u) => `/patients/${u.id}/dashboard`;
const stat = (body, label) => body.match(new RegExp(`<dt>${label}</dt><dd>([^<]*)</dd>`))?.[1];
const clock = (date, zone) => new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(date);

test("AC1 signed out, both dashboard routes redirect to sign-in with the info flash", async () => {
  for (const p of ["/dashboard", "/patients/1/dashboard"]) {
    const b = t0.newBrowser();
    const res = await b.get(p);
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, "/login");
    assert.match((await b.get("/login")).body, /Please sign in to see that page\./);
  }
});

test("AC2 /dashboard forwards to the user's own dashboard, keeping only an allowed range", async () => {
  const u = await t0.makeUser();
  const b = await signIn(u);
  assert.equal((await b.get("/dashboard")).headers.location, dash(u));
  assert.equal((await b.get("/dashboard?range=7d")).headers.location, `${dash(u)}?range=7d`);
  for (const junk of ["junk", "toString", "7d&range=3h", "%0d%0aX:1"]) {
    const res = await b.get(`/dashboard?range=${junk}`);
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, dash(u));
  }
});

test("AC3 (I8) someone else's id, from any role, and malformed ids are 404 with no health-data query", async (t) => {
  const owner = await t0.makeUser();
  await seed(owner.id, [{ ago: 7.5 * MIN, mgdl: 287 }]);
  const viewers = [await t0.makeUser(), await t0.makeUser({ role: "admin" }), await t0.makeUser({ role: "clinician" })];
  const spy = t.mock.method(pg.Pool.prototype, "query");
  const healthQueries = () => spy.mock.calls.filter((c) => String(c.arguments[0]).includes("glucose_readings")).length;
  for (const v of viewers) {
    const b = await signIn(v);
    for (const p of [dash(owner), "/patients/abc/dashboard", "/patients/0/dashboard", "/patients/2147483648/dashboard", `/patients/0${owner.id}/dashboard`]) {
      const before = healthQueries();
      const res = await b.get(p);
      assert.equal(res.status, 404, p);
      assert.doesNotMatch(res.body, /\b287 mg\/dL/);
      assert.equal(healthQueries(), before, `no health query for ${p}`);
    }
  }
  // Control: the spy does see dashboard queries.
  const before = healthQueries();
  assert.equal((await (await signIn(owner)).get(dash(owner))).status, 200);
  assert.ok(healthQueries() > before);
});

test("AC4 own dashboard shows the newest reading with arrow words, class and age; never another user's", async () => {
  const u = await t0.makeUser();
  const other = await t0.makeUser();
  await seed(u.id, [{ ago: 47.5 * MIN, mgdl: 150 }, { ago: 7.5 * MIN, mgdl: 123, direction: "FortyFiveUp" }]);
  await seed(other.id, [{ ago: 3.5 * MIN, mgdl: 287 }]);
  const res = await (await signIn(u)).get(dash(u));
  assert.equal(res.status, 200);
  assert.equal(res.headers["cache-control"], "private, no-store");
  assert.match(res.body, /<strong>123 mg\/dL<\/strong>/);
  assert.match(res.body, /<span aria-hidden="true">↗<\/span> <span>rising slowly<\/span>/);
  assert.match(res.body, /class="reading__class">In range</);
  assert.match(res.body, /<p>[78] minutes ago \([^)]+\)<\/p>/);
  assert.doesNotMatch(res.body, /No reading in the last 15 minutes/);
  assert.match(res.body, /<svg viewBox="0 0 800 300" role="img" aria-labelledby="chart-title chart-desc">/);
  assert.match(res.body, /<title id="chart-title">Glucose, last 24 hours<\/title>/);
  assert.match(res.body, /<desc id="chart-desc">2 CGM readings, lowest 123 mg\/dL, highest 150 mg\/dL\.<\/desc>/);
  // Every reading on this page is printed as "<n> mg/dL"; a bare /287/ also matched chart tick coordinates such as x="287.7".
  assert.doesNotMatch(res.body, /\b287 mg\/dL/);
});

test("AC5 stats are exact, inclusive at the target edges, against site defaults or the user's range; future rows excluded", async () => {
  const u = await t0.makeUser();
  const values = [70, 180, 69, 181, 100, 120, 140];
  await seed(u.id, values.map((mgdl, i) => ({ ago: (60 + i * 30) * MIN, mgdl })));
  await seed(u.id, [{ ago: -30 * MIN, mgdl: 300 }]); // T-018 allows up to 1 h ahead; not counted
  const b = await signIn(u);
  let body = (await b.get(dash(u))).body;
  assert.equal(stat(body, "Readings"), "7");
  assert.equal(stat(body, "Average"), "123 mg/dL"); // 860 / 7 = 122.86
  assert.equal(stat(body, "Lowest"), "69 mg/dL");
  assert.equal(stat(body, "Highest"), "181 mg/dL");
  assert.match(body, /<desc id="chart-desc">7 CGM readings, lowest 69 mg\/dL, highest 181 mg\/dL\.<\/desc>/); // chart excludes it too
  assert.equal(stat(body, "Below range \\(under 70 mg/dL\\)"), "14%");
  assert.equal(stat(body, "In range \\(70–180 mg/dL\\)"), "71%");
  assert.equal(stat(body, "Above range \\(over 180 mg/dL\\)"), "14%");
  await q("UPDATE users SET target_low = 100, target_high = 160 WHERE id = $1", [u.id]);
  body = (await b.get(dash(u))).body;
  assert.equal(stat(body, "Below range \\(under 100 mg/dL\\)"), "29%"); // 70, 69
  assert.equal(stat(body, "In range \\(100–160 mg/dL\\)"), "43%"); // 100, 120, 140
  assert.equal(stat(body, "Above range \\(over 160 mg/dL\\)"), "29%"); // 180, 181
});

test("AC6 the range picks the window; unknown values mean 24 hours; the active link is marked", async () => {
  const u = await t0.makeUser();
  await seed(u.id, [{ ago: 6 * 60 * MIN, mgdl: 222 }, { ago: 60 * MIN, mgdl: 111 }]);
  const b = await signIn(u);
  const three = (await b.get(`${dash(u)}?range=3h`)).body;
  assert.equal(stat(three, "Readings"), "1");
  assert.match(three, /<a href="[^"]*\?range=3h" aria-current="page">3 hours<\/a>/);
  for (const r of ["24h", "junk", "toString"]) {
    const body = (await b.get(`${dash(u)}?range=${r}`)).body;
    assert.equal(stat(body, "Readings"), "2", r);
    assert.match(body, /<a href="[^"]*\?range=24h" aria-current="page">24 hours<\/a>/);
    assert.equal((body.match(/aria-current="page"/g) ?? []).length, 1);
  }
});

test("AC7 empty states and the stale line", async () => {
  const none = await t0.makeUser();
  const empty = (await (await signIn(none)).get(dash(none))).body;
  assert.match(empty, /No CGM readings yet\. <a href="\/account">Set up xDrip\+ uploads on your account page<\/a>, or <a href="\/patients\/\d+\/readings\/new">add a fingerstick<\/a>\./);
  assert.doesNotMatch(empty, /<svg/);

  const old = await t0.makeUser();
  await seed(old.id, [{ ago: 6 * 60 * MIN, mgdl: 140 }]);
  const body = (await (await signIn(old)).get(`${dash(old)}?range=3h`)).body;
  assert.match(body, /<p>No readings in the last 3 hours\.<\/p>/);
  assert.match(body, /<strong>140 mg\/dL<\/strong>/);
  assert.match(body, /No reading in the last 15 minutes\./);
  assert.doesNotMatch(body, /<svg/);
});

test("T-020 AC7 fingersticks are dots: never the current reading or in the stats; a fingerstick-only chart", async () => {
  const u = await t0.makeUser();
  await seed(u.id, [{ ago: 60 * MIN, mgdl: 100 }, { ago: 55 * MIN, mgdl: 120 }, { ago: 10 * MIN, mgdl: 333, source: "manual" }]);
  const body = (await (await signIn(u)).get(dash(u))).body;
  assert.match(body, /<strong>120 mg\/dL<\/strong>/, "the newest CGM reading is current");
  assert.equal(stat(body, "Readings"), "2");
  assert.equal(stat(body, "Highest"), "120 mg/dL");
  assert.equal((body.match(/<circle class="chart__dot"/g) ?? []).length, 1);
  assert.match(body, /<desc id="chart-desc">2 CGM readings, lowest 100 mg\/dL, highest 120 mg\/dL\. 1 fingerstick readings\.<\/desc>/);
  assert.match(body, /<figcaption>Line: CGM readings\. Dots: fingerstick readings\.<\/figcaption>/);
  assert.match(body, new RegExp(`<a href="/patients/${u.id}/readings">Fingerstick readings</a> <a href="/patients/${u.id}/readings/new">Add a fingerstick</a>`));

  const only = await t0.makeUser();
  await seed(only.id, [{ ago: 10 * MIN, mgdl: 140, source: "manual" }]);
  const page = (await (await signIn(only)).get(dash(only))).body;
  assert.match(page, /No CGM readings yet\./);
  assert.match(page, /<desc id="chart-desc">1 fingerstick readings\.<\/desc>/);
  assert.equal((page.match(/<circle class="chart__dot"/g) ?? []).length, 1);
  assert.match(page, /<g class="chart__point"><title>140 mg\/dL, [^<]+<\/title>/, "hover shows the value and time");
  assert.doesNotMatch(page, /class="chart__line"/);
  assert.doesNotMatch(page, /<dl class="stats">/);

  // The hover text carries the notes, escaped, on their own line.
  const noted = await t0.makeUser();
  await seed(noted.id, [{ ago: 10 * MIN, mgdl: 95, source: "manual" }]);
  await q("UPDATE glucose_readings SET notes = $2 WHERE user_id = $1", [noted.id, "after <lunch> & walk"]);
  const tip = (await (await signIn(noted)).get(dash(noted))).body;
  assert.match(tip, /<title>95 mg\/dL, [^<\n]+\nafter &lt;lunch&gt; &amp; walk<\/title>/);
});

test("AC8 the time-zone setting: saves, shows, rejects bad input, and UTC works", async () => {
  const u = await t0.makeUser();
  await seed(u.id, [{ ago: 7.5 * MIN, mgdl: 130 }]);
  const b = await signIn(u);
  const zoneOf = async () => (await q("SELECT timezone FROM users WHERE id = $1", [u.id])).rows[0].timezone;

  const saved = await b.post("/account/timezone", { timezone: "America/New_York" });
  assert.equal(saved.status, 303);
  assert.equal(saved.headers.location, "/account");
  const account = (await b.get("/account")).body;
  assert.match(account, /Your time zone has been saved\./);
  assert.match(account, /<option value="America\/New_York" selected>/);
  assert.equal(await zoneOf(), "America/New_York");
  const { rows } = await q("SELECT reading_time FROM glucose_readings WHERE user_id = $1", [u.id]);
  const page = (await b.get(dash(u))).body;
  // The date is added when the 7.5 minutes cross midnight in that zone, so it is optional here.
  const escaped = clock(rows[0].reading_time, "America/New_York").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(page, new RegExp(`\\((?:[A-Z][a-z]{2} \\d{1,2}, )?${escaped}\\)`));
  assert.match(page, /Times are shown in America\/New_York\. <a href="\/account#timezone">Change time zone<\/a>/);

  for (const form of [{ timezone: "Mars/Olympus" }, {}, [["timezone", "UTC"], ["timezone", "UTC"]]]) {
    const res = await b.post("/account/timezone", form);
    assert.equal(res.status, 422);
    assert.match(res.body, /Choose a time zone from the list\./);
    assert.match(res.body, /aria-invalid="true" aria-describedby="timezone-error"/);
    assert.match(res.body, /name="version" value="\d+"/); // the upload form still works
    assert.equal(await zoneOf(), "America/New_York");
  }

  assert.equal((await b.post("/account/timezone", { timezone: "UTC" })).status, 303);
  assert.match((await b.get("/account")).body, /<option value="UTC" selected>/);
  await q("UPDATE users SET timezone = 'EST' WHERE id = $1", [u.id]); // PostgreSQL accepts it; the list does not
  assert.match((await b.get(dash(u))).body, /Times are shown in UTC\./);

  const out = await t0.newBrowser().post("/account/timezone", { timezone: "UTC" });
  assert.equal(out.status, 303);
  assert.equal(out.headers.location, "/login");
});

test("AC9 the header shows Dashboard only when signed in", async () => {
  assert.doesNotMatch((await t0.newBrowser().get("/")).body, /href="\/dashboard"/);
  const b = await signIn(await t0.makeUser());
  assert.match((await b.get("/")).body, /<a href="\/dashboard">Dashboard<\/a>/);
});
