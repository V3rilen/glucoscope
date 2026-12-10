// T-023: articles R43–R51. Real app, real glucoscope_test database, synthetic rows.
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
// An article straight in the database. Returns { id, slug, title }.
async function addArticle({ status = "published", title = `Article ${++n}`, body = "Some **text**." } = {}) {
  const slug = `article-${++n}`;
  const { rows } = await q("INSERT INTO articles (title, slug, body, status) VALUES ($1, $2, $3, $4) RETURNING id", [title, slug, body, status]);
  return { id: rows[0].id, slug, title };
}
const article = async (id) => (await q("SELECT title, slug, body, status FROM articles WHERE id = $1", [id])).rows[0] ?? null;
const marks = async (table, articleId) => (await q(`SELECT count(*)::int AS n FROM ${table} WHERE article_id = $1`, [articleId])).rows[0].n;
const form = (over = {}) => ({ title: "A title", slug: "", status: "published", body: "Hello", ...over });

test("AC8 the seeded starter article is published and readable signed out", async () => {
  const res = await t0.newBrowser().get("/articles/connect-xdrip-to-glucoscope");
  assert.equal(res.status, 200);
  assert.match(res.body, /<h1>Connect xDrip\+ to Glucoscope<\/h1>/);
  assert.match(res.body, /<a href="\/account" rel="noopener noreferrer">your account page<\/a>/);
});

test("AC1 signed out: only published articles are listed and readable; drafts, unknown and malformed slugs are 404", async () => {
  const pub = await addArticle();
  const draft = await addArticle({ status: "draft" });
  const b = t0.newBrowser();
  const list = await b.get("/articles");
  assert.equal(list.status, 200);
  assert.match(list.body, new RegExp(`<a href="/articles/${pub.slug}">${pub.title}</a>`));
  assert.doesNotMatch(list.body, new RegExp(`/articles/${draft.slug}"`));
  assert.doesNotMatch(list.body, /New article|Saved articles/);
  const page = await b.get(`/articles/${pub.slug}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /<strong>text<\/strong>/);
  for (const path of [`/articles/${draft.slug}`, "/articles/no-such-article", "/articles/Bad_Slug", `/articles/${"a".repeat(81)}`]) {
    assert.equal((await b.get(path)).status, 404, path);
  }
  assert.equal(list.setCookies.length, 0, "a signed-out read creates no session");
});

test("AC1 empty list says No articles yet.", async () => {
  await q("DELETE FROM articles");
  assert.match((await t0.newBrowser().get("/articles")).body, /<p>No articles yet\.<\/p>/);
});

test("AC2 an admin creates, edits and deletes; changes show on the next request; delete removes saves and likes", async () => {
  const admin = await signIn(await t0.makeUser({ role: "admin" }));
  const created = await admin.post("/articles/create", form({ title: "Reading your chart" }));
  assert.equal(created.status, 303);
  assert.equal(created.headers.location, "/articles/reading-your-chart");
  const { id } = (await q("SELECT id FROM articles WHERE slug = 'reading-your-chart'")).rows[0];
  assert.match((await t0.newBrowser().get("/articles")).body, /Reading your chart/);

  const edited = await admin.post(`/articles/${id}/edit`, form({ title: "Reading the chart", slug: "chart-help", body: "New\r\nbody" }));
  assert.equal(edited.headers.location, "/articles/chart-help");
  assert.deepEqual(await article(id), { title: "Reading the chart", slug: "chart-help", body: "New\nbody", status: "published" });
  assert.match((await t0.newBrowser().get("/articles")).body, /Reading the chart/);

  const reader = await signIn(await t0.makeUser());
  await reader.post(`/articles/${id}/save`);
  await reader.post(`/articles/${id}/like`);
  assert.equal(await marks("article_saves", id), 1);
  assert.equal(await marks("article_likes", id), 1);
  const del = await admin.post(`/articles/${id}/delete`);
  assert.equal(del.headers.location, "/articles");
  assert.equal(await article(id), null);
  assert.equal((await marks("article_saves", id)) + (await marks("article_likes", id)), 0);
  assert.equal((await admin.post(`/articles/${id}/delete`)).status, 303, "a repeat delete is idempotent");
  assert.equal((await admin.get(`/articles/${id}/edit`)).status, 404);
});

test("AC2 invalid input is a 422 with values kept; duplicate and reserved slugs get their own messages", async () => {
  const admin = await signIn(await t0.makeUser({ role: "admin" }));
  const taken = await addArticle();
  const before = (await q("SELECT count(*)::int AS n FROM articles")).rows[0].n;
  const cases = [
    [form({ title: "", body: "Kept body" }), /Enter a title of 1 to 150 characters\./],
    [form({ body: "" }), /Write between 1 and 20,000 characters\./],
    [form({ status: "secret" }), /Choose Draft or Published\./],
    [form({ slug: "Not OK!" }), /Use lowercase letters, numbers and single dashes/],
    [form({ title: "日本語" }), /Add a web address using letters and numbers\./],
    [form({ slug: taken.slug }), /Another article already uses this address\. Choose a different one, or leave it blank/],
    [form({ title: taken.slug.replace("-", " ") }), /An article with this title already has that address\./],
    [form({ slug: "saved" }), /This address is reserved\./],
    [form({ title: "Create" }), /This address is reserved\./],
    [form({ slug: "recommended" }), /This address is reserved\./],
  ];
  for (const [body, message] of cases) {
    const res = await admin.post("/articles/create", body);
    assert.equal(res.status, 422, JSON.stringify(body));
    assert.match(res.body, message);
  }
  assert.match((await admin.post("/articles/create", form({ title: "", body: "Kept body" }))).body, />Kept body<\/textarea>/);
  assert.equal((await q("SELECT count(*)::int AS n FROM articles")).rows[0].n, before);
  // The edit form validates the same way and changes nothing.
  const bad = await admin.post(`/articles/${taken.id}/edit`, form({ slug: "saved" }));
  assert.equal(bad.status, 422);
  assert.equal((await article(taken.id)).slug, taken.slug);
});

// Every admin route, in one list: a new admin route must be added here.
const adminRoutes = (id) => [
  ["GET", "/articles/create"],
  ["POST", "/articles/create", form()],
  ["GET", `/articles/${id}/edit`],
  ["POST", `/articles/${id}/edit`, form({ title: "Hacked" })],
  ["POST", `/articles/${id}/delete`],
];
const send = (b, [method, path, body]) => (method === "GET" ? b.get(path) : b.post(path, body ?? {}));

test("AC3 only admins write: user and clinician get 403 before any id check or validation; signed out goes to sign-in", async () => {
  const a = await addArticle();
  const before = await article(a.id);
  const count = async () => (await q("SELECT count(*)::int AS n FROM articles")).rows[0].n;
  const total = await count();
  for (const role of ["user", "clinician"]) {
    const b = await signIn(await t0.makeUser({ role }));
    for (const r of adminRoutes(a.id)) assert.equal((await send(b, r)).status, 403, `${role} ${r[0]} ${r[1]}`);
    // A malformed id is 403, not 404; an invalid body is 403, not 422.
    for (const r of [["GET", "/articles/abc/edit"], ["POST", "/articles/abc/edit", form()], ["POST", "/articles/abc/delete"], ["POST", "/articles/create", { title: "" }], ["POST", `/articles/${a.id}/edit`, { title: "" }]]) {
      assert.equal((await send(b, r)).status, 403, `${role} ${r[0]} ${r[1]}`);
    }
  }
  for (const r of adminRoutes(a.id)) {
    const res = await send(t0.newBrowser(), r);
    assert.equal(res.status, r[0] === "GET" ? 302 : 303, `${r[0]} ${r[1]}`);
    assert.equal(res.headers.location, "/login");
  }
  assert.deepEqual(await article(a.id), before);
  assert.equal(await count(), total);
});

test("AC4 admins see drafts and admin controls; users, clinicians and visitors see neither", async () => {
  const draft = await addArticle({ status: "draft" });
  const admin = await signIn(await t0.makeUser({ role: "admin" }));
  const list = await admin.get("/articles");
  assert.match(list.body, new RegExp(`${draft.title}</a> <span class="badge">Draft</span>`));
  assert.match(list.body, /<a href="\/articles\/create">New article<\/a>/);
  assert.match(list.body, new RegExp(`<a href="/articles/${draft.id}/edit">Edit`));
  assert.match(list.body, /0 saves/);
  assert.match(list.body, /<nav aria-label="Admin" class="admin-nav">/);
  const page = await admin.get(`/articles/${draft.slug}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /Draft — only admins can see this\./);
  assert.match(page.body, new RegExp(`<a href="/articles/${draft.id}/edit">Edit</a>`));
  assert.doesNotMatch(page.body, /\/save"|\/like"/, "no Save or Like on a draft");

  const pub = await addArticle();
  for (const b of [await signIn(await t0.makeUser()), await signIn(await t0.makeUser({ role: "clinician" })), t0.newBrowser()]) {
    assert.equal((await b.get(`/articles/${draft.slug}`)).status, 404);
    const l = await b.get("/articles");
    assert.doesNotMatch(l.body, new RegExp(`/articles/${draft.slug}"`));
    assert.doesNotMatch(l.body, /New article|\/edit"|saves|class="admin-nav"/);
    assert.doesNotMatch((await b.get(`/articles/${pub.slug}`)).body, /\/edit"/);
  }
});

test("AC5 save: idempotent, only your own saved published articles, Remove from the list returns to it, drafts can't be saved", async () => {
  const a = await addArticle({ title: "First saved" });
  const b2 = await addArticle({ title: "Second saved" });
  const draft = await addArticle({ status: "draft" });
  const userA = await t0.makeUser();
  const ba = await signIn(userA);
  const res = await ba.post(`/articles/${a.id}/save`);
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, `/articles/${a.slug}`);
  await ba.post(`/articles/${a.id}/save`);
  assert.equal(await marks("article_saves", a.id), 1, "a repeat stores one row");
  await ba.post(`/articles/${b2.id}/save`);
  await q("UPDATE article_saves SET created_at = now() - interval '1 hour' WHERE article_id = $1", [a.id]);

  // A draft: no row and no "Article saved." flash (the earlier saves' flashes are shown first).
  assert.match((await ba.get("/articles")).body, /Article saved\./);
  const d = await ba.post(`/articles/${draft.id}/save`);
  assert.equal(d.headers.location, "/articles");
  assert.equal(await marks("article_saves", draft.id), 0);
  assert.doesNotMatch((await ba.get("/articles")).body, /Article saved\./);

  // Unpublish hides a saved article from R46 but keeps the save; publishing again brings it back.
  await q("UPDATE articles SET status = 'draft' WHERE id = $1", [b2.id]);
  assert.doesNotMatch((await ba.get("/articles/saved")).body, /Second saved/);
  assert.equal(await marks("article_saves", b2.id), 1);
  await q("UPDATE articles SET status = 'published' WHERE id = $1", [b2.id]);
  const saved = await ba.get("/articles/saved");
  assert.ok(saved.body.indexOf("Second saved") < saved.body.indexOf("First saved"), "newest saved first");
  assert.match(saved.body, /<input type="hidden" name="from" value="saved">/);
  // Another user sees none of A's saves, and A's state on the article page.
  const bb = await signIn(await t0.makeUser());
  assert.match((await bb.get("/articles/saved")).body, /You haven't saved any articles yet\./);
  await ba.post(`/articles/${a.id}/like`);
  const asB = (await bb.get(`/articles/${a.slug}`)).body;
  assert.match(asB, />Save<\/button>/);
  assert.match(asB, />Like<\/button>/);
  const asA = (await ba.get(`/articles/${a.slug}`)).body;
  assert.match(asA, />Remove from saved<\/button>/);
  assert.match(asA, />Unlike<\/button>/);
  const out = (await t0.newBrowser().get(`/articles/${a.slug}`)).body;
  assert.doesNotMatch(out, /<form method="post" action="\/articles\/\d+\/(save|unsave|like|unlike)"/);
  assert.match(out, /Sign in to save or like this article/);

  const removed = await ba.post(`/articles/${a.id}/unsave`, { from: "saved" });
  assert.equal(removed.headers.location, "/articles/saved");
  assert.match((await ba.get("/articles/saved")).body, /Removed from saved articles\./);
  assert.equal((await ba.post(`/articles/${a.id}/unsave`, { from: "https://evil.example" })).headers.location, `/articles/${a.slug}`, "only the fixed value redirects to the list");

  const anon = await t0.newBrowser().post(`/articles/${b2.id}/save`);
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.location, "/login");
  assert.equal(await marks("article_saves", b2.id), 1);
  for (const id of ["abc", "0", "2147483648"]) assert.equal((await ba.post(`/articles/${id}/save`)).status, 404, id);
});

test("AC6 like: idempotent, and the public count is the number of distinct likers", async () => {
  const a = await addArticle();
  const users = [await signIn(await t0.makeUser()), await signIn(await t0.makeUser()), await signIn(await t0.makeUser())];
  for (const b of users) { await b.post(`/articles/${a.id}/like`); await b.post(`/articles/${a.id}/like`); }
  await users[2].post(`/articles/${a.id}/unlike`);
  assert.equal(await marks("article_likes", a.id), 2);
  const visitor = t0.newBrowser();
  assert.match((await visitor.get(`/articles/${a.slug}`)).body, /· 2 likes</);
  assert.match((await visitor.get("/articles")).body, new RegExp(`${a.title}</a></h2>\\s*<p class="hint">Updated [^<]* · 2 likes</p>`));
  assert.equal((await t0.newBrowser().post(`/articles/${a.id}/like`)).headers.location, "/login");
});

test("AC7 a hostile body renders no live HTML on the article page", async () => {
  const a = await addArticle({ body: "<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) [y](JAVASCRIPT:alert(1)) [z](&#106;avascript:alert(1))\n\n![p](https://example.com/p.png)" });
  const res = await t0.newBrowser().get(`/articles/${a.slug}`);
  assert.equal(res.status, 200);
  const page = res.body;
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/, "the typed HTML is shown as text");
  assert.doesNotMatch(page, /<script/i);
  assert.doesNotMatch(page, /<img/i);
  assert.doesNotMatch(page, /href="\s*javascript/i);
});

test("AC8 Articles is in the header signed in and out; the admin sub-nav marks the current page", async () => {
  assert.match((await t0.newBrowser().get("/articles")).body, /<a href="\/articles">Articles<\/a>/);
  assert.match((await (await signIn(await t0.makeUser())).get("/account")).body, /<a href="\/articles">Articles<\/a>/);
  const admin = await signIn(await t0.makeUser({ role: "admin" }));
  assert.match((await admin.get("/admin/users")).body, /<a href="\/admin\/users" aria-current="page">Users<\/a>/);
  assert.match((await admin.get("/articles")).body, /<a href="\/articles" aria-current="page">Articles<\/a>/);
});
