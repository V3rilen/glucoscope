# Contracts — Glucoscope

> **Status: descriptive.** This file lists what exists in the code as of T-004 (branch `chore/test-harness`, base `main` @ `489b198`), with the database sections updated for T-009 (branch `feat/migration-runner`, 2026-12-02) and for schema v1, T-013 (branch `feat/schema-v1`, 2026-12-02). The one forward-looking section is § 12, and it is labelled as such. Anything not confirmed by the code or by the owner is written `UNKNOWN — needs human confirmation`.
>
> **How to use it.** Before you add, change or remove anything listed here, find its entry. If your change alters an entry, it is a **contract change** (`AGENTS.md` § 7 step 8): update this file in the same pull request, state the blast radius, and keep it backward-compatible or document a migration path. If you find a contract in the code that is not listed here, that is a gap. Surface it.
>
> **Test coverage.** `npm test` runs the app tests in `test/` ([T-004](../tasks/T-004.md)); `npm run test:db` runs the PostgreSQL suite in `test-db/` against `glucoscope_test` ([T-009](../tasks/T-009.md)). Each entry's **Guarded by** names the test file that fails if the contract breaks. An entry no test can guard says so, and why. For the regression-safety step (`AGENTS.md` § 7 step 8), run `npm test`, `npm run test:db` and the gate suites (`architecture.md` § 6).

## 1. Routes and endpoints

Every request goes through the middleware chain in § 2 in order. Application routes live in `src/routes/index.js` (R1, R2) and the routers it mounts, `src/routes/auth.js` and `src/routes/account.js` (R6–R12, T-015 and T-018). The xDrip+ API (R13, R14, T-018) is `src/routes/api.js`, mounted by `src/app.js` at `/api/v1` above the form parser and the session (§ 2 M5a). Guards: `requireLogin` and `requireGuest` (`src/middleware/auth.js`). `requireRole` is [T-017](../tasks/T-017.md).

| # | Method | Path | Auth | Handler | Success response | Other responses |
|---|---|---|---|---|---|---|
| R1 | `GET` (and `HEAD`, which Express answers automatically from a `GET` route) | `/` | none | `showHome`, `src/controllers/homeController.js:3-5` | `200`, HTML, renders `pages/home` with `{ title: 'Home' }` | Render failure → error handler, 500 (§ 3.3) |
| R2 | `GET` (and `HEAD`) | `/health` | none, public on purpose | `showHealth`, `src/controllers/homeController.js:7-10` | `200`, `application/json`, body exactly `{"status":"ok"}` | `503`, body exactly `{"status":"unavailable"}` when `checkConnection()` returns `false` |
| R3 | `GET`, `HEAD` | any path that matches a file under `public/`, served **at the site root**. Today the only file is `public/css/styles.css` → `/css/styles.css` | none | `express.static(path.join(rootDir, 'public'))`, `src/app.js:32`, default options | `200` with the file and serve-static's default `Cache-Control: public, max-age=0` | A directory path without a trailing slash redirects (`GET /css` → `301 Location: /css/`, no `no-store`), and `/css/` then gives R5 (404). A miss falls through to the next middleware, which leads to R5. |
| R4 | `OPTIONS` | `/`, `/health` | none | the router's automatic `OPTIONS` responder (Express 5 `router` package) | `200`, `text/plain`, body `GET, HEAD`, header `Allow: GET, HEAD`, plus `no-store` (M7) | — |
| R5 | any other | anything R1–R4 do not answer, including other methods on `/` and `/health` (for example `POST /`) | none | `notFound` then `errorHandler`, `src/middleware/errorHandler.js` | n/a | `404` HTML error page (§ 3.3). Express 5 sends no `405`. |
| R6 | `GET` | `/register` | `requireGuest` | `showRegister`, `src/controllers/authController.js` | `200` form (email, display name, password, confirm). Registration closed → `200` with the closed copy and no form | signed in → `302` `/account`; a missing `site_settings` row fails closed (500) |
| R7 | `POST` | `/register` | `requireGuest` | `register` | validates, inserts the user with role `user` (server-chosen), regenerates the session, sets the flash "Your account has been created.", `303` `/account` | validation → `422` form re-rendered; duplicate email (case-insensitive) → `422`; closed → `403` with "Registration is closed. Already have an account? Sign in." |
| R8 | `GET` | `/login` | `requireGuest` | `showLogin` | `200` form. Creates no session row | signed in → `302` `/account` |
| R9 | `POST` | `/login` | `requireGuest` | `login` | right password: regenerate, `303` `/account` | any failure (wrong password, unknown email, inactive account, missing field) → `401`, one message, byte-identical bodies |
| R10 | `POST` | `/logout` | `requireLogin` | `logout` | regenerate (old row deleted), flash "You have signed out.", `303` `/login`. No `GET /logout` (404) | signed out → `303` `/login`, no flash, no session row |
| R11 | `GET` (and `HEAD`) | `/account` | `requireLogin` | `showAccount`, `src/controllers/accountController.js` | `200`: "Welcome, {display name}", name, email, role, and the "xDrip+ uploads" section (§ 4): Create, or Replace behind a `<details>` confirm step. Never contains the secret | signed out → `302` `/login` with the info flash "Please sign in to see that page."; `HEAD` → `303`, no flash |
| R12 | `POST` | `/account/upload-secret` | `requireLogin` | `createUploadSecret` | the hidden `version` (users.`updated_at` in µs, a string) matches → a new secret replaces any old one; `200` `pages/upload-secret` shows the address once (never in `sess`, a flash or a redirect) | stale or non-numeric `version` (reload, double tap, old tab) → `409` `pages/upload-secret-used`, nothing changed; signed out → `303` `/login`. Not idempotent on purpose |
| R13 | `POST` | `/api/v1/entries` | `api-secret` header (I12), never the cookie | `requireUploadSecret` → `express.json({ limit: '1mb' })` → `postEntries`, `src/controllers/apiController.js` | `200` `{"inserted":n,"duplicates":d,"skipped":s}`. Idempotent (`ON CONFLICT DO NOTHING`) | § 3.4 |
| R14 | any | any other method or path under `/api/v1` (including `GET`, `HEAD`, `OPTIONS /api/v1/entries`) | none | `apiNotFound` | n/a | `404` `{"error":"not found"}`; logs method and path only, never the query string |

**R12–R14 (T-018) guarded by:** `test-db/xdrip.test.js`.

**Redirect codes (T-015):** every redirect after a `POST` is `303`; `requireLogin` on `GET` and `requireGuest` on `GET` use `302` (`requireGuest` on a non-`GET` uses `303`); `requireLogin` on any other method (including `HEAD`) uses `303` with no flash. **Guarded by:** `test-db/auth.test.js`, `test-db/authProduction.test.js`, `test/auth.test.js`.

**R1, invariant:** `GET /` renders HTML with status 200 and needs no database. **Blast radius:** the header brand link and the "Home" nav link (`src/views/partials/header.liquid:3,5`) and the "Back to home" link on the error page (`src/views/pages/error.liquid:5`) all point here. **Guarded by:** `test/app.test.js` (status, content type, layout and page content).

**R2, invariant:** the path stays `/health`. The status is `200` only when `SELECT 1` succeeds, otherwise `503`. The body is `{"status":"ok"|"unavailable"}` and never includes error details. `connectionTimeoutMillis: 5000` (`src/models/db.js:6`) bounds both the connection attempt and the wait for a free pool slot: a database host that accepts TCP but never replies gives `503` within about 5 seconds (the T-006 hang is fixed), and once all 10 pool clients are busy a further `query()` rejects after 5 seconds (a 500 through the error handler) and `/health` returns `503`. `server.js` waits for `waitForDatabase()` before listening, so while the database is down at startup there is no HTTP server and `/health` does not answer at all; a permanent error (§ 5) exits 1 at once, and a transient one exits 1 after the last retry. The default retry schedule can take up to approximately 68 seconds (10 attempts, 2 s apart, each up to 5 s). **Blast radius:** `README.md`, uptime monitors, `src/models/db.js` and `server.js`. **Guarded by:** `test/app.test.js` (200/503 shape); `test-db/healthTimeout.test.js` (silent host: `checkConnection` false and `GET /health` 503 within 15 s, after the host accepted the connection); `test-db/server.test.js` (exits 1 without listening on `28P01` and on an unset URL; listens and serves 200 when the database is up); `test-db/startup.test.js` and `test/db.test.js` (`waitForDatabase` success, fail-fast codes, retries, unset URL).

**R3, invariant:** static files are served at the root, not under `/public`. Static responses are sent **before** the `Cache-Control` middleware and the form parser, so they do **not** carry `Cache-Control: private, no-store` (§ 2). Nothing with user data may ever be put in `public/`. **Blast radius:** `src/views/layouts/main.liquid:7` links `/css/styles.css`. Moving the mount or the file breaks every page's styling. **Guarded by:** `test/app.test.js` (`/css/styles.css` with `public, max-age=0`, no `/public` prefix, `GET /css` → 301; `/views/…` and `/src/views/…` template paths → 404 with no template source).

**R4, invariant:** `OPTIONS` on a defined route is answered by the router, not by app code, and reveals only the allowed methods. **Guarded by:** `test/app.test.js` (`OPTIONS /` and `OPTIONS /health`).

**R5, invariant:** unmatched requests get an HTML 404 through the global error handler, never Express's default page. **Guarded by:** `test/app.test.js` (`GET /nope`, `POST /`) and `test/errorHandler.test.js`.

Verified by running the app on 2026-11-17 (`OPTIONS /` → 200 `Allow: GET, HEAD`; `GET /css` → 301 `/css/`; `GET /css/styles.css` → `Cache-Control: public, max-age=0`; `POST /` and `GET /nope` → 404 with `private, no-store`; no `X-Powered-By` on any of them). Since T-004, `test/app.test.js` asserts all of these.

## 2. Global middleware chain (order is a contract)

From `src/app.js`. The order matters. Each layer applies only to requests that reach it.

| # | Line | Middleware / setting | Invariant | Breaks if changed |
|---|---|---|---|---|
| M1 | 22–24 | LiquidJS registered as the `liquid` view engine, views root `src/views/` | `res.render('pages/x')` resolves to `src/views/pages/x.liquid` | Every `res.render` call (R1, error handler) |
| M2 | 25 | `app.disable('x-powered-by')` | No `X-Powered-By` header on any response | Small information leak if removed |
| M3 | 26 | `app.locals.siteName = 'Glucoscope'` | Every template gets `siteName` | Layout `<title>`, header, footer, home page (§ 4) |
| M4 | 30 | `trust proxy = 1`, **only when `NODE_ENV === 'production'`** | In production `req.ip`, `req.protocol` and `req.secure` come from the first proxy hop (Cloudflare or `cloudflared`). In any other environment they don't. | Nothing reads `req.ip`, `req.protocol` or `req.secure` today. Future secure cookies and rate limiting will depend on this. The comment at `src/app.js:28-29` describes that future need; **no sessions exist yet.** |
| M5 | 32 | `express.static(public/)` | R3. Runs before M6 and M7. | Static files would start getting `no-store` if moved below M7 |
| M5a | — | `app.use('/api/v1', apiRouter)` (T-018) | Above M6 and the session: the router sets `Cache-Control: private, no-store` first, checks the `api-secret` header **before** any body is parsed, runs `express.json` on `POST /entries` only, answers every other `/api/v1` request with a JSON 404, and handles its own errors as JSON (§ 3.4). M6, M7 and M7a–c never run for `/api/v1`, so no session is read or created and no `Set-Cookie` is sent | Moving it below M6 lets anyone make the server parse form bodies before auth; below M7a lets a cookie reach the API (I11 (4), I12) |
| M6 | 33 | `express.urlencoded({ extended: false })` | Parses `application/x-www-form-urlencoded` bodies into `req.body`, using Express 5 / body-parser defaults (100 kb limit). A body it rejects raises a 4xx error that goes **straight to the error handler, skipping M7**: oversized → 413, unsupported charset → 415, a `Content-Encoding` it can't decode (for example a body that claims gzip but isn't) → 400. With `extended: false` a merely odd body does not error. The error page still carries `no-store`, because `errorHandler` sets it (§ 3.3). | Future form handlers. No handler reads `req.body` today. |
| M7 | 36–39 | sets `Cache-Control: private, no-store` | **Every response that reaches this point** (R1, R2, R4 and R5) carries `Cache-Control: private, no-store`, so neither Cloudflare nor browsers store pages that may contain health data. Errors raised before it (in M5 or M6) skip it; `errorHandler` sets the same header on every error page, so I3 holds anyway (§ 3.3). | Health data could be cached by Cloudflare or a shared browser. Security invariant (§ 9 I3). |
| M7a | — | `session` (`express-session` + `connect-pg-simple`, cookie `glucoscope.sid`) | After M7, **after** M5 so assets never touch the store. `httpOnly`, explicit `SameSite=Lax`, `Secure` in production (needs M4), `maxAge` 7 days, `rolling`, `saveUninitialized: false`, `resave: false`. `sess` keys are a subset of `cookie`, `userId`, `flash` | Sessions, sign-in, § 9 |
| M7b | — | `loadUser` | Skipped when `req.session.userId` is absent (no query). Otherwise one primary-key lookup (never `password_hash`); a missing or inactive user **regenerates** the session (never `destroy`) and continues signed out. Sets `req.user` and `res.locals.currentUser` | Every guard, the header |
| M7c | — | `flash` | `req.flash(type, message)` (`success`, `info`, `error`; fixed copy only). Wraps `res.render`: moves the queue to `res.locals.flash` on the next render, except for `HEAD`, an empty queue, or `statusCode >= 400` | Feedback across redirects |
| M8 | 41 | `app.use(routes)` | Mounts R1, R2 and R6–R12 | — |
| M9 | 43 | `notFound` | Turns any request that reaches it into a 404 error | R5 |
| M10 | 44 | `errorHandler` | Must be last, and must keep exactly **four** parameters (`src/middleware/errorHandler.js:13-14`). Express recognizes an error handler by its arity. | With 3 parameters Express treats it as normal middleware: errors would reach Express's default handler and could leak stack traces |

Not present: no app-wide JSON body parser (`express.json` runs only on R13, after the secret check), no CSRF tokens (ADR 0003: `SameSite=Lax` only), no CORS, no `method-override`, no compression, security-header (CSP/HSTS), logging or rate-limit middleware (rate limiting is [T-016](../tasks/T-016.md)).

**Guarded by:** `test/app.test.js` (M1 views root, by every page and error-page render; M2 on pages, `/health`, static files, 404s and parser errors; M3; M4 off; M5–M7 headers; M6 parser errors), `test/app.production.test.js` (M4 on), `test/errorHandler.test.js` (M10 arity). M1's production template cache can't be observed from a test and is not guarded. The "Not present" list is checked by review only.

## 3. Request and response contracts

### 3.1 HTML pages (R1)
`Content-Type: text/html; charset=utf-8`. The page is the `main` layout (§ 4) wrapping `pages/home`. Headers include `Cache-Control: private, no-store` (M7) and no `X-Powered-By` (M2).

### 3.2 `/health` (R2)
`Content-Type: application/json; charset=utf-8`. Body `{"status":"ok"}` (200) or `{"status":"unavailable"}` (503). With § 3.4, one of two JSON surfaces in the app.

### 3.3 Error responses (R5 and any thrown or rejected error) — `src/middleware/errorHandler.js`
- **Always HTML.** It renders `pages/error` even for a JSON route such as `/health`. The `/api/v1` router has its own JSON handler (§ 3.4) and never forwards errors here.
- **Status:** `err.status` if it is from 400 to 599, otherwise `500` (line 17).
- **Logging:** only status ≥ 500 errors are logged, as the full error object via `console.error` (line 18).
- **Already-started responses:** if `res.headersSent`, it delegates to Express's default handler (line 15).
- **`Cache-Control: private, no-store`** is set by the handler itself on every error page (line 22). Errors raised before M7 (a rejected form body, a static-file failure) skip M7, so without this their error pages had no `no-store`. Added by T-004 (2026-11-18).
- **If `pages/error` itself fails to render**, the render error goes to Express's built-in final handler. That handler prints a stack trace whenever `NODE_ENV` is not `production` (another reason for I1).
- **Titles:** `"Page not found"` for 404, otherwise `"Error"` (line 24). The heading renders as `{{ status }}: {{ title }}`.
- **Public messages, exactly** (lines 7–11):
  - 404 → `We couldn't find that page.`
  - other < 500 → `That request couldn't be processed.`
  - ≥ 500 → `Something went wrong on our end. Please try again.`
- **`err.publicMessage` and `err.link` (T-015):** an error may carry a `publicMessage` (replaces the default message) and a `link` (`{ href, text }`, rendered after it). Defaults are unchanged. The registration-closed page is rendered by the controller with its own copy (403) and does not use them yet.
- The page always includes a **"Back to home"** link to `/` (`src/views/pages/error.liquid:5`).
- **Stack traces:** `stack` is `null` when `NODE_ENV === 'production'`, otherwise `err.stack`, which renders in `<pre class="error-stack">` (line 27, `error.liquid:6-8`). The 404 error's message includes `req.originalUrl`, so in development a user-supplied URL is echoed back inside the stack. That is safe only because of output escaping (§ 9 I2).

**Invariant:** no internal detail (stack, SQL, error message) reaches the client in production. **Guarded by:** `test/app.production.test.js` (404 and 413 pages in production) and `test/errorHandler.test.js` (500 in production; status mapping, titles, messages, logging, `headersSent`, `Cache-Control`).

### 3.4 xDrip+ API (R13, R14) — `src/routes/api.js`, `src/controllers/apiController.js` (T-018)
Every reply is `application/json` with `Cache-Control: private, no-store`, no `Set-Cookie` and no `Access-Control-*` header.

| Case | Status | Body |
|---|---|---|
| Stored | 200 | `{"inserted":n,"duplicates":d,"skipped":s}`; `inserted + duplicates + skipped` = entries received |
| Missing, malformed, unknown or inactive secret | 401 | `{"error":"unauthorized"}` (one body for every case; a malformed header runs no query) |
| Not a JSON content type; or JSON that is not an array or object | 400 | `{"error":"expected a JSON array of entries"}` |
| `entity.parse.failed` (including a top-level scalar) | 400 | `{"error":"invalid JSON"}` |
| `entity.too.large` (over 1 MB after inflation) | 413 | `{"error":"request too large"}` |
| `charset.unsupported`, `encoding.unsupported` | 415 | `{"error":"unsupported content"}` |
| Any other parser 4xx | that status | `{"error":"bad request"}` |
| Any other method or path under `/api/v1` | 404 | `{"error":"not found"}` |
| Anything else | 500 | `{"error":"server error"}` |

**Entry rules** (`src/lib/xdripEntries.js` `parseEntries`): an array, or one object (wrapped). An entry is kept only if `type === "sgv"`, `sgv` is an integer 20–600 and `date` an integer epoch-ms from 2000-01-01 to now + 1 h; otherwise it counts as skipped. `direction` (1–32 chars), `device` (1–100 chars) and `noise` (integer 0–9) become NULL when invalid or containing `\u0000`. Kept readings are sorted by date; a repeated date keeps the last copy. Every stored value satisfies the table's CHECKs, so the phone can never make a batch fail. **Logging:** one line per upload, `xdrip upload user=<id> inserted=n duplicates=d skipped=s`; 5xx log `api error <code>` only; the 404 line has the path, never the query string. If headers were already sent, the handler destroys the socket.

**Guarded by:** `test-db/xdrip.test.js`, `test/xdripEntries.test.js`.

## 4. View and template contracts

Configured at `src/app.js:11-18`: root `src/views/`, layouts `src/views/layouts/`, partials `src/views/partials/`, extension `.liquid`, `outputEscape: 'escape'`, and `cache` on only in production.

| Template | Kind | Variables it reads | Set by |
|---|---|---|---|
| `src/views/layouts/main.liquid` | layout `main`, defines block `content` | `title`, `siteName` | each page's render locals and `app.locals` |
| `src/views/pages/home.liquid` | page (`{% layout 'main' %}`) | `siteName` | `app.locals` |
| `src/views/pages/error.liquid` | page | `status`, `title`, `message`, `stack` | `errorHandler` |
| `src/views/pages/login.liquid`, `register.liquid` | pages | `values`, `failed`, `loginFailed` / `errors`, `values`, `duplicateEmail`, `closed`, `passwordRule` | `authController` |
| `src/views/pages/account.liquid` | page | `account` (`req.user`: id, displayName, email, role), `upload` (`{ has, version }` from `hasUploadSecret`) | `accountController` |
| `src/views/pages/upload-secret.liquid`, `upload-secret-used.liquid` | pages (T-018) | `account`, `url` (the upload address, plain text in `<code class="secret">`, never in an `<a>` or the title) / none | `accountController.createUploadSecret` |
| `src/views/partials/flash.liquid` | partial, first child of `<main>`, outside `{% block content %}` | `flash` (passed explicitly) | `main.liquid` |
| `src/views/partials/field-error.liquid` | partial | `id`, `message` | `register.liquid` |
| `src/views/partials/header.liquid` | partial, included with `{% render %}` | `siteName`, `currentUser` (both passed explicitly; must render when `currentUser` is unset, because an M6 parser error reaches the error handler before the session runs) | `main.liquid` |
| `src/views/partials/footer.liquid` | partial, included with `{% render %}` | `siteName` (passed explicitly) | `main.liquid:14` |

**Invariants**
- Every page sets `title` and uses `{% layout 'main' %}` with `{% block content %}`. The browser tab reads `{{ title }} | {{ siteName }}`.
- Partials are included with `render`, which **isolates scope**: a partial sees only the variables passed to it (today just `siteName`). Adding a variable to a partial means passing it explicitly in `main.liquid`.
- `outputEscape: 'escape'` HTML-escapes every `{{ }}` output by default (§ 9 I2).
- Page-level user-facing text: `<html lang="en">`; `<nav aria-label="Main">` with "Home" and, signed out, "Sign in" and "Create account"; signed in, the display name, "Account" and a "Sign out" `<button>` in a `POST` form (a future skip link must target `<main>`, not the `<h1>`); the footer disclaimer "*{{ siteName }} displays glucose data for information only and is not a medical device.*" (`footer.liquid:3`).

**CSS class coupling** (`public/css/styles.css` ↔ templates): `container` (`main.container`, header, footer), `site-header`, `site-header__inner`, `site-header__brand`, `site-footer`, `lead`, `error-stack`, `flash`, `flash--success|info|error`, `error-summary`, `form`, `field`, `field-error`, `hint`, `link-button`, `details`, `site-header__form`, `secret`. Renaming one on either side silently drops its styling.

**Guarded by:** `test-db/auth.test.js` (header, nav, form accessibility attributes, flash placement and roles); `test/app.test.js` (the layout title, `lang`, stylesheet link, brand and nav links, footer disclaimer and home heading; the error page's title, heading, message and "Back to home" link). The CSS class coupling is checked by review only.

## 5. Public interfaces — exported module signatures

| Module | Export | Signature and behaviour | Callers (blast radius) |
|---|---|---|---|
| `src/app.js` | `default` | The configured Express app. **Does not call `listen`**, so it can be imported by tests. | `server.js:1`, and the T-004 tests (`test/*.test.js`). |
| `src/routes/index.js` | `default` | An Express `Router` with R1, R2 and the routers below | `src/app.js:4,41` |
| `src/routes/auth.js`, `src/routes/account.js` | `default` | Routers for R6–R10 and R11 | `src/routes/index.js` |
| `src/config.js` | `readSessionSecret(env)` → `string` | Throws (message with a `Next:` line, never the value) when `SESSION_SECRET` is unset, under 32 characters, or the `.env.example` placeholder | `server.js`, `src/app.js` |
| `src/models/sessionStore.js` | `store`, `storeOptions`, `storePool`, `closeSessionStore()` | Own `pg.Pool` (`TimeZone=UTC`, `max: 5`); code-only `errorLog`; `createTableIfMissing: false`; prune every 15 minutes (off when `NODE_ENV=test`). `closeSessionStore()` stops the timer and ends the pool | `src/middleware/session.js`, tests |
| `src/middleware/session.js` | `createSession(secret)`, `regenerate(req)`, `save(req)` | Cookie settings per M7a; promise wrappers | `src/app.js`, controllers, `loadUser` |
| `src/middleware/loadUser.js`, `flash.js`, `auth.js` | `loadUser`, `flash`, `requireLogin`, `requireGuest` | M7b, M7c, R6–R11 guards | `src/app.js`, routers |
| `src/middleware/validation/auth.js` | `registerRules`, `loginRules`, `readResult(req)`, `COPY` | express-validator chains; passwords 8 to 72 **bytes** | `authController` |
| `src/models/userModel.js` | `createUser({ email, password, displayName })` → id, `verifyLogin(email, password)` → `{ id }` or `null`, `DUMMY_HASH`, `DuplicateEmailError` | bcryptjs cost 12, async only. `password_hash` never leaves this file. Re-checks the 72-byte limit (bcryptjs truncates silently). `users` write errors are rethrown with only the code and constraint (I9) | `authController` |
| `src/models/uploadSecretModel.js` (T-018) | `hashForStorage(sha1hex)`, `findUserByUploadSecret(sha1hex)` → `{ id }` or `null`, `hasUploadSecret(userId)` → `{ has, version }`, `replaceUploadSecret(userId, version)` → plain secret or `null` (stale) | `upload_secret_hash` never leaves this file. Stored value = SHA-256 hex of the lowercase hex SHA-1 xDrip+ sends. Secret = 16 random bytes as 32 hex chars. Errors rethrown with the code only (I9). `version` = `users.updated_at` in µs, a string | `uploadAuth`, `accountController` |
| `src/models/readingModel.js` (T-018) | `insertCgmReadings(userId, readings)` → rows inserted | One `unnest` insert with `ON CONFLICT (user_id, reading_time) WHERE source = 'cgm' DO NOTHING`; empty input runs no query; errors rethrown with the code only | `apiController` |
| `src/lib/xdripEntries.js` (T-018) | `parseEntries(body, now?)` → `{ readings, skipped, repeats }`, `NotEntriesError` | Pure; § 3.4 entry rules | `apiController` |
| `src/middleware/uploadAuth.js` (T-018) | `requireUploadSecret` | Reads only the `api-secret` header; sets `req.uploader = { id }` | `src/routes/api.js` |
| `src/controllers/apiController.js` (T-018) | `postEntries`, `apiNotFound`, `apiErrorHandler(err, req, res, next)` | § 3.4. `apiErrorHandler` **must keep 4 parameters** | `src/routes/api.js` |
| `src/models/siteSettingsModel.js` | `isRegistrationOpen()` | A missing `site_settings` row throws, so registration fails closed | `authController` |
| `src/controllers/homeController.js` | `showHome(req, res)` | Renders `pages/home` | `src/routes/index.js:6` |
| | `showHealth(req, res)` → `Promise<void>` | Async. Awaits `checkConnection()`, which never rejects. | `src/routes/index.js:7` |
| `src/middleware/errorHandler.js` | `notFound(req, res, next)` | Calls `next(err)` with `err.status = 404`, message `Not found: <originalUrl>` | `src/app.js:43` |
| | `errorHandler(err, req, res, next)` | § 3.3. **Must keep 4 parameters.** | `src/app.js:44` |
| `src/models/db.js` | `query(text, params?)` → `Promise<pg.QueryResult>` | Thin pass-through to `pool.query`. `params` is optional. **Errors propagate** to the caller and so to the global error handler. Values must always be passed as `$1`-style parameters, never concatenated into `text` (comment at line 23; § 9 I4). | No callers yet |
| | `checkConnection()` → `Promise<boolean>` | Runs `SELECT 1`. Returns `true` or `false` and **never throws**. On failure it logs only a label and the error code (§ 9 I9). | `src/controllers/homeController.js:8` |
| | `withClient(fn)` → `Promise<unknown>` | Checks out one client, attaches its own `error` listener (logs label and code only), runs `fn(client)`, and returns its result or rethrows its error. In `finally` it **destroys** the client (`release(err)`) if `fn` threw, the connection errored, the transaction status is not idle (`I`), or the session still holds an advisory lock; otherwise it returns it to the pool. The listener is removed just before release. | `database/migrate.js`, `database/seed.js`, `database/reset.js` |
| | `DatabaseStartupError` | Error class for startup failures. Its message holds only the mapped cause, the code and a `Next:` line, and it carries no `cause`. | `server.js` |
| | `waitForDatabase({ attempts = 10, delayMs = 2000 })` → `Promise<void>` | Uses the URL captured when the pool was built. Throws at once on an unset `DATABASE_URL` (`Next: copy .env.example to .env`) or a permanent code: `28P01`, `28000`, `3D000` (`Next: check DATABASE_URL and APP_DB_PASSWORD in .env`) or `ERR_INVALID_URL` (`Next: fix DATABASE_URL in .env (copy the format from .env.example)`). Otherwise retries, then throws after the last attempt (`Next: start the database with npm run db:up`). | `server.js` |
| `database/lib/lock.js` | `MIGRATION_LOCK_KEY` = `739184203` | The one session-level advisory-lock key (`pg_advisory_lock(bigint)`) shared by `db:migrate`, `db:seed` and `db:reset`. **T-010's `db:restore` must use the same key.** Changing it lets two `db:*` runs overlap. | the three CLIs; `test-db/` |
| | `withMigrationLock(client, fn)` | `pg_try_advisory_lock`, else prints "Waiting for another db:* run to finish..." and blocks on `pg_advisory_lock`. Runs `fn`, then unlocks in `finally` and throws if the lock was not held; an unlock failure never replaces `fn`'s error. Taken once, by each CLI; library functions never take it. | the three CLIs |
| `database/lib/migrator.js` | `planMigrations(client, dir, { confirmDestructive })` → pending files | Creates `schema_migrations` if missing (`ensureHistory`), validates **every** file and the history (name, `0000`, duplicate, missing, renamed, checksum, out of order, markers, unconfirmed destructive file, tables without history, invalid indexes) and refuses before anything is applied. | `applyMigrations`, `runSeed`, `database/reset.js` |
| | `applyMigrations(client, dir, { confirmDestructive, transactional, rerun })` → applied files | Applies pending files in version order and records each in `schema_migrations`. Caller holds the lock. Default files: one transaction each, refused if they end it themselves. `-- migrate:no-transaction` files: run outside a transaction, then the invalid-index check, then recorded. `transactional: true` (reset) runs inside the caller's transaction and refuses no-transaction files. `rerun` (default `npm run db:migrate`) is the command each failure's `Next:` line names. After a failure it always rolls back and asks the server (`pg_xact_status`) whether a file's own `COMMIT` had already committed, and says so. | `database/migrate.js`, `database/reset.js` |
| | `transactionCommitted(client, id)` → `Promise<boolean>` | Runs `SELECT pg_xact_status($1::xid8)` for a transaction ID taken right after `BEGIN`, to tell after a failure and `ROLLBACK` whether a file's own `COMMIT` had already committed it. `undefined` ID → `false`; an unknown answer or a failed query → `true` (logged as label and code only). Error paths use this, never `client.getTransactionStatus()`, which is stale right after a failed query. | `applyMigrations`, `database/lib/seeder.js`, `database/reset.js` |
| | `ensureHistory(client)` | `CREATE TABLE IF NOT EXISTS public.schema_migrations` (`data-model.md` § 2) | `planMigrations` |
| `database/lib/seeder.js` | `runSeed(client, { migrationDir, seedPath, testSeedPath, includeTest, transactional, rerun })` | Refuses when `schema_migrations` is missing or any migration is pending; runs `seed.sql`, then (only with `includeTest`) `seed-test.sql`, each in its own transaction, or with `transactional: true` (reset) inside the caller's transaction. Each `Next:` line names the command to rerun (`rerun`, default `npm run db:seed`, or `npm run db:seed -- --test` with `includeTest`). | `database/seed.js`, `database/reset.js` |
| `database/lib/guards.js` | `assertSeedEnvironment(env, operation)`, `assertDatabaseAllowlist(client, env)`, `assertTestDatabase(client, env)`, `SAFE_DATABASES` | Refusal guards (§ 7.1 `NODE_ENV`; allowlist `glucoscope`, `glucoscope_test`, checked on the URL **and** `current_database()` of the working client; the four test-database guards). | `database/seed.js`, `database/reset.js`, `test-db/helpers/testDb.js` |
| `database/lib/output.js` | `refuse(reason, next)`, `fail(reason, next)`, `CliError`, `printCliError(err)`, `logDatabaseError(err, label)`, `sqlState(err)` | Every refusal and failure is a typed `CliError` whose message ends in a `Next:` line (an empty `next` throws). `printCliError` prints a `CliError`'s message, or for anything else only `Database command failed (<code>).` plus a `Next:` line, and sets exit code 1. | the three CLIs, the migrator and seeder |
| `database/lib/paths.js` | `databasePaths(env)` | `database/migrations/`, `database/seed.sql`, `database/seed-test.sql`; or, **only when `NODE_ENV=test`**, the same three under `GLUCOSCOPE_DB_FIXTURE_DIR` (§ 7.1). | the three CLIs |

**Operator CLIs** (`database/*.js`, run through the npm scripts in § 7.3). Each exits 0 on success and 1 on any refusal or failure, printing a `Next:` line:
- `db:migrate [-- --confirm-destructive]`: takes the lock, then `applyMigrations`. A missing or empty `database/migrations/` applies nothing and exits 0.
- `db:seed [-- --test]`: with `--test`, refuses unless `NODE_ENV` is `development` or `test` (before connecting), then takes the lock and refuses unless the database is on the allowlist, all before any file is read; then `runSeed`.
- `db:reset -- --yes`: refuses unless `NODE_ENV` is `development` or `test` and `--yes` is given (both before connecting), then takes the lock and refuses unless the database is on the allowlist; then `DROP SCHEMA public CASCADE`, `CREATE SCHEMA public`, all migrations (destructive ones included: `--yes` is the confirmation) and both seed files. If no pending file is `-- migrate:no-transaction`, all of it is **one transaction** and a failure leaves the database as it was, unless a file ran its own `COMMIT`, which commits the drop too; reset detects that and says the database may be part-built. Otherwise the drop and create are committed first and the rest is not atomic (`data-model.md` § 6). Failures while migrating or seeding name `npm run db:reset -- --yes` as the rerun; a validation refusal from the runner names `npm run db:migrate`, and a file that ended its own transaction says to inspect the schema rather than rerun.
- **Known limit:** the allowlist checks names, and production will likely also be named `glucoscope`, so `NODE_ENV=development npm run db:reset -- --yes` on a production host would pass every guard (`architecture.md` § 2, handed to T-006).

**Guarded by:** `src/app.js` → `test/app.test.js` (no `listen` on import, I6). Routes and controllers → `test/app.test.js`. `notFound`, `errorHandler` → `test/errorHandler.test.js`. `query`, `checkConnection` → `test/db.test.js`. `withClient` → `test/db.test.js` (release order and rules, mocked) and `test-db/withClient.test.js` (real backends: a discarded client's backend is gone, a clean one is reused). `waitForDatabase` → `test/db.test.js` and `test-db/startup.test.js`. Lock → `test-db/lock.test.js` and `test-db/cli.test.js` (`db:seed` waits). Migrator → `test-db/migrate.test.js` and `test-db/cli.test.js` (spawned `db:migrate`). Seeder → `test-db/seed.test.js`. Guards → `test-db/guards.test.js` and `test-db/cli.test.js` (spawned refusals). Output → `test/output.test.js`. Reset → `test-db/cli.test.js`. `server.js` startup → `test-db/server.test.js`.

**Import side effect:** importing `src/models/db.js` immediately creates the `pg.Pool` (line 4) and attaches an `error` listener (lines 19–21). Connections open lazily, on the first query. `pool.end()` is never called, and there is no shutdown hook in `server.js`.

`server.js` is the process entry point. It exports nothing.

## 6. Data contracts

PostgreSQL is the only datastore, reached through `src/models/db.js` and operator CLIs in `database/`. `database/migrations/` holds `0001_initial_schema.sql` (`roles`, `users`, `glucose_readings`, `event_types`, `events`, `site_settings`, plus the `set_updated_at()` and `is_valid_timezone()` functions) `0002_session_table.sql` (`session`) and `0003_upload_secret.sql` (`users.upload_secret_hash`, a credential, T-018); `schema_migrations` is created at runtime by `ensureHistory()`. Every table, column, constraint and index is listed in `data-model.md` § 2, which is the inventory for them. `database/seed.sql` holds the default `roles`, the one `site_settings` row and the three starting `event_types`; it never writes `users` or `session`. The caregiver, comment and support tables are not built yet.

Pool configuration sets `connectionString`, `connectionTimeoutMillis: 5000` and `allowExitOnIdle: true`; `max` remains 10 and no explicit SSL is configured. `withClient(fn)` destroys clients after errors, open transactions or advisory locks. `waitForDatabase()` retries transient failures and fails fast on permanent connection errors.

Table-level contracts and the planned schema: see [`data-model.md`](./data-model.md).

## 7. Environment variables and configuration

The app reads env vars through `process.env`. `npm start` and `npm run dev` load `.env` if it exists (`--env-file-if-exists`, `package.json:12-13`). `.env` is gitignored (`.gitignore`), and `.env.example` is the committed template.

### 7.1 Read directly by app code

| Var | Read at | Required? | Default | Controls | Secret? |
|---|---|---|---|---|---|
| `NODE_ENV` | `src/app.js:9`, `src/middleware/errorHandler.js:27`, `database/lib/guards.js:7,33`, `database/lib/paths.js:9` | Must be `production` in production (§ 9 I1) | unset, which behaves as "not production" | **Security-relevant.** If it is anything other than exactly `production` (including unset or `prod`): stack traces render on error pages, `trust proxy` is off, and the Liquid template cache is off. It also **gates destructive tooling**: `db:reset` and `db:seed --test` refuse unless it is `development` or `test`; `test:db` refuses `production`; `GLUCOSCOPE_DB_FIXTURE_DIR` is honoured only when it is `test` | no |
| `SESSION_SECRET` | `src/config.js` (`readSessionSecret`), called by `server.js` before the database wait and by `src/app.js` | **required**; at least 32 characters and not the `.env.example` placeholder, or startup exits 1 with a `Next:` line | none | Signs the session cookie. Tests set their own in-process. | **yes**, never log it |
| `PORT` | `server.js:4` | optional | `3000` | Listening port | no |
| `DATABASE_URL` | `src/models/db.js:3`; parsed by `database/lib/guards.js:15` for the allowlist | Effectively required (the app and every `db:*` CLI use it; startup refuses when unset). If unset, `pg` falls back to the `PG*` vars and its own defaults (localhost:5432, OS user) | none | PostgreSQL connection string | **yes**, it contains the DB password |
| `TEST_DATABASE_URL` | `database/lib/guards.js:27`, `test-db/helpers/testDb.js` | required by `npm run test:db`, which throws (never skips) when it is unset | none | Connection string for `glucoscope_test`. Must parse to `glucoscope_test`, differ from `DATABASE_URL`, and connect to `current_database() = glucoscope_test` | **yes**, it contains the app-role password |
| `GLUCOSCOPE_DB_FIXTURE_DIR` | `database/lib/paths.js:9` | test-only | unset | Folder holding `migrations/`, `seed.sql`, `seed-test.sql` for the `db:*` CLIs, so `test:db` never writes into `database/`. **Ignored unless `NODE_ENV=test`.** | no |

`.env.example` lists `NODE_ENV`, `PORT`, `SESSION_SECRET`, `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `DATABASE_URL` and `TEST_DATABASE_URL`. Current `db:*` CLIs use `DATABASE_URL`; `MIGRATION_DATABASE_URL` is future T-011 scope.

**Compose-only variables** (read by `docker-compose.yml` and `database/docker-init/*.sh` when the database volume is first created; no app code reads them):

| Var | Read at | Controls | Secret? |
|---|---|---|---|
| `POSTGRES_PASSWORD` | `docker-compose.yml` (`:?` — compose refuses to start without it) | the `postgres` superuser password of the dev database | **yes**. Known dev limit: `.env` holds it and `npm start` loads `.env`, so the dev app process holds the superuser password (`architecture.md` § 2). Production must not do this (T-006). |
| `APP_DB_PASSWORD` | `docker-compose.yml`, `database/docker-init/01-create-app-user.sh` (passed as a psql variable, never interpolated into SQL) | the `glucoscope_app` password | **yes** |

Changing either in `.env` after the volume exists changes nothing in PostgreSQL (`README.md`).

### 7.2 Read implicitly by `pg` (not referenced in app code, but they change behaviour)
From `node_modules/pg/lib/connection-parameters.js` and `defaults.js` (pg 8.23.1). If `DATABASE_URL` is set, its values take precedence. These vars fill only the fields the URL leaves out (`connection-parameters.js:59-61, 9-23`).

| Var | Fills | Note |
|---|---|---|
| `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` | host, port, user, password, database | `PGPASSWORD` is a secret. If no database is given, it defaults to the user name. |
| `PGSSLMODE` | SSL (`disable` → off; `prefer`/`require`/`verify-ca`/`verify-full` → on; `no-verify` → on without cert verification) | Read only when the config gives no `ssl`. Today nothing sets SSL, so this var decides it. |
| `PGSSLNEGOTIATION`, `PGOPTIONS`, `PGCLIENT_ENCODING`, `PGREPLICATION`, `PGAPPNAME` | the matching connection parameters | — |
| `PGCONNECT_TIMEOUT`, `PGBINARY` | read into `ConnectionParameters`, but **no effect on the pure-JS client this app uses** | `connect_timeout` is used only in `getLibpqConnectionString` (`connection-parameters.js:143-150`), which only the native client calls (`pg/lib/native/client.js:98`), and `pg-native` is not installed. The JS client's connect timeout comes only from `connectionTimeoutMillis` (`client.js:116`). `binary` comes from the config object, not the env (`client.js:102`). |
| `USER` (or `USERNAME` on Windows) | default user | `defaults.js:5` |
| `PGPASSFILE` / `~/.pgpass` | password, when none is given | Through the `pgpass` module, which pg marks deprecated (`node_modules/pg/lib/client.js:25-26, 299`) |

### 7.3 Package and runtime contracts (`package.json`)
- `"type": "module"`: ESM only. `require` is not allowed (course rubric, `PROJECT_PLAN.md` § 2).
- `"engines": { "node": ">=22.9.0" }`: needed for `--env-file-if-exists` (added in Node 22.9.0) and `import.meta.dirname` (`src/app.js:7`).
- Scripts: `start` = `node --env-file-if-exists=.env server.js`; `dev` = `node --watch --env-file-if-exists=.env server.js`. `test` = `node --import ./test/setup.js --test "test/**/*.test.js"` (T-004): Node's built-in runner, each file in its own process, with `test/setup.js` preloaded as the database tripwire. It does **not** load `.env`.
- Database scripts (T-009, ADR 0002): `db:up` = `docker compose up -d --wait`; `db:migrate`, `db:seed`, `db:reset` = `node --env-file-if-exists=.env database/<name>.js` (flags after `--`: `--confirm-destructive`, `--test`, `--yes`; § 5); `test:db` = `node --env-file-if-exists=.env --test --test-concurrency=1 --test-timeout=60000 "test-db/**/*.test.js"` (files one at a time against `glucoscope_test`; no tripwire). There is no `db:setup`.
- Runtime dependencies (exact versions from `package-lock.json`): `express` 5.3.0, `liquidjs` 10.30.1, `pg` 8.23.1, `express-session` 1.19.0 (MIT), `connect-pg-simple` 10.0.0 (MIT), `bcryptjs` 3.0.3 (BSD-3-Clause; pure JavaScript, owner's choice), `express-validator` 7.3.2 (MIT). No `cors`, `method-override` or CSRF library (ADR 0003). See `architecture.md` § Stack.
- Dev dependency: `pg-connection-string` `^2.14.1` (owner call 4, T-009): the same range `pg` 8.23.1 requires, so npm keeps one copy and the guards parse URLs exactly as `pg` does. **Bump it only together with `pg`.** `database/lib/guards.js` imports it, and so do `db:seed` and `db:reset`; in an install without dev dependencies it still resolves, because `pg` itself depends on it (`package-lock.json`).

### 7.4 Feature flags
**None.** Verified by grep: there is no flag library and no env var or config key used as a toggle. `NODE_ENV` is an environment switch, not a feature flag.

## 8. Integrations, events, scheduled jobs

| Category | Inventory |
|---|---|
| Third-party integrations called by code | **PostgreSQL only** (`src/models/db.js`, `database/`). Failure: `query` rejects, `checkConnection` returns `false`, and startup retries or exits. Timeout: 5 seconds for pool connection/queue waits (§ 6). |
| Infrastructure in the request path, not called by code | **Cloudflare**, the owner's decision in `PROJECT_PLAN.md` § 8. The app's only coupling is M4 (`trust proxy`) and M7 (`no-store`). How the origin is connected and its SSL mode are `UNKNOWN — needs human confirmation` (T-006). |
| Events, queues, webhooks published or consumed | **None** (grep finds no emitter, queue or webhook code) |
| Scheduled jobs and cron | **One internal timer (T-015):** `connect-pg-simple` prunes expired `session` rows every 15 minutes (`unref`'d; off under `NODE_ENV=test`); it has no entry point. **Anonymous `session` rows** exist for a signed-out visitor only when a flash is set: the `requireLogin` redirect, logout, and the `loadUser` regeneration. They are pruned after their 7-day lifetime and are unthrottled until [T-016](../tasks/T-016.md). No cron in the repo. DB backups (`pg_dump`) are planned in `PROJECT_PLAN.md` § 8 but do not exist (T-006). |
| Inbound integrations (T-018) | **xDrip+** on the user's phone posts readings to R13 (Nightscout REST protocol, `api-secret` header). Failure: xDrip+ retries; resends are absorbed by `ON CONFLICT`. Not throttled until [T-016](../tasks/T-016.md) |
| Outbound HTTP calls | **None** |

## 9. Cross-cutting invariants

| # | Invariant | Where | What breaks if violated | Guarded by |
|---|---|---|---|---|
| I1 | Production runs with `NODE_ENV` exactly `production` | § 7.1 | Stack traces reach users (from the app's error handler and from Express's final handler), `trust proxy` is off (future secure cookies won't set), templates are recompiled on every render | `test/app.production.test.js`, `test/errorHandler.test.js` (code side); the server setting — T-006 |
| I2 | Template output is HTML-escaped by default (`outputEscape: 'escape'`). Never output user content with `| raw`. | `src/app.js:16` | XSS, including through the development stack trace, which echoes the request URL | `test/app.test.js` (a `<script>` URL is escaped in the stack) |
| I3 | Every non-static response, including every error page, carries `Cache-Control: private, no-store`, and static files are never user-specific | M5, M7, `errorHandler.js:22` | Health data cached at Cloudflare or in a browser | `test/app.test.js`, `test/app.production.test.js`, `test/errorHandler.test.js` |
| I4 | SQL values are passed only as `$n` parameters, never string-concatenated | `src/models/db.js:23` | SQL injection | review only. App code runs no SQL beyond `SELECT 1`; the runner and seeder pass `schema_migrations` values and lock keys as `$n` parameters (migration and seed files are SQL text run as written). `test/db.test.js` checks that `query()` passes `text` and `params` through unchanged |
| I5 | The error handler stays last and keeps 4 parameters | M10 | Express's default error page, which may leak detail | `test/errorHandler.test.js` (4 parameters); "stays last" by review |
| I6 | `src/app.js` never calls `listen`; only `server.js` does | § 5 | Tests could no longer import the app without opening a port | `test/app.test.js` |
| I7 | No secret is committed. Secrets live only in `.env` (gitignored). | `.gitignore`, `.githooks/pre-commit`, `scripts/ci-checks.sh` | Credential leak | the secret scan in the pre-commit hook and CI (`scripts/test/test-pre-commit.sh`, `test-ci-checks.sh`) |
| I8 | Glucose and other health data is never sent to an admin view (owner decision, `PROJECT_PLAN.md` § 3) | Planned. No data route exists yet. Enforcement (`requirePatientAccess`) is handed to the dashboard task; `requireRole` is T-017. | Privacy breach. Becomes a code-level contract when the first data route lands. | n/a until built |
| I10 | Authentication and session rules (T-015): the role is chosen by the server at registration (the body is never read for it); `sess` keys are a subset of `cookie`, `userId`, `flash`; `password_hash` never leaves `userModel.js` (never logged, rendered, or put in `res.locals` or `sess`); flash messages are fixed literal strings (no request data, because `sess` is stored); `users` write errors are sanitised in the model; async bcryptjs only (no `hashSync`, `compareSync`, `genSaltSync`, `setRandomFallback`); a login failure gives one message and runs one `compare` even for an unknown email | `src/models/userModel.js`, `src/middleware/flash.js`, `src/controllers/authController.js` | Privilege escalation, credential and PII leaks, account enumeration | `test-db/auth.test.js`, `test/auth.test.js`. **Review only:** flash literals, no `*Sync` hashing |
| I11 | CSRF without tokens (ADR 0003): (1) no change to application state on `GET` or `HEAD` and no `method-override` (the only `GET` session side effects: the rolling `expire` touch, writing or consuming a flash, the `loadUser` regeneration); (2) every `Set-Cookie` has an explicit `SameSite=Lax` (or `Strict`), never `None`; (3) no CORS and no `Access-Control-Allow-Credentials`; (4) non-browser endpoints (`/api/v1/entries`, T-018) authenticate with a header secret, never the session cookie (I12) | `src/middleware/session.js`, routers | CSRF on a state-changing route | `test-db/auth.test.js` (GET allowlist walker with self-test, `SameSite` on every cookie source, no CORS headers, no `cors`/`method-override` dependency) |
| I12 | xDrip+ upload secret (T-018, ADR 0004): only `users.upload_secret_hash` (SHA-256 of the SHA-1) is stored; the plain secret is shown once in the R12 reply and never stored, logged, or put in `sess`, a flash, a URL other than the shown address, or `<title>`; `/api/v1` authenticates by the `api-secret` header only, is mounted above M6 and the session, checks the secret before parsing any body, and never logs the header, bodies, query strings or error messages | `src/models/uploadSecretModel.js`, `src/routes/api.js`, `src/app.js` | Upload rights leaked through a dump or logs; unauthenticated parsing cost; a cookie authenticating an upload | `test-db/xdrip.test.js` (AC2, AC8–AC11), `test-db/schema.test.js` (only allowed secret column) |
| I9 | Database errors are logged as a label and the error code only: never `message`, `detail`, `hint`, the error object, `cause`, query text, row values, URLs or passwords. **Built** (T-009) for the migration, seed, reset and lock paths, every CLI's top-level error output, `withClient`, `waitForDatabase` and `server.js` startup, and (owner-approved 2026-12-02) the pool's idle-client listener and `checkConnection`. **Not yet:** `errorHandler` still logs full errors (T-011, which also makes I9 binding). | `database/lib/output.js`, `database/lib/migrator.js`, `database/lib/seeder.js`, `database/lib/lock.js`, `src/models/db.js`, `server.js` | Health data and emails echoed in PostgreSQL messages reach logs | sentinel tests (a value that must never appear, plus the code that must): `test-db/cli.test.js` (failing migration and failing reset, `22P02`; CLI `28P01`), `test-db/migrate.test.js` and `test-db/seed.test.js` (`22P02`), `test-db/withClient.test.js`, `test/db.test.js`, `test/output.test.js`, `test-db/server.test.js`, `test-db/startup.test.js`. **Review only:** the pool's idle-client listener (`db.js:19-21`; the pool instance is not exported, so no test can emit on it) and the lock-cleanup log line (`lock.js:21`). `errorHandler` → T-011 |

## 10. Absent today (recorded as fact so no one assumes otherwise)

Accounts, sign-in and sessions exist since T-015 (R6–R11). There is no password reset, no email verification, no auth audit log, no role-gated page (T-017), no CSRF tokens (ADR 0003), **no rate limiting (login, register and xDrip+ uploads are unthrottled until [T-016](../tasks/T-016.md))**, no code that reads the health tables (T-018 writes `glucose_readings` from xDrip+ only), no `/api/v1` endpoint besides `POST /entries` (no treatments, devicestatus or status), no input validation beyond the auth forms and the xDrip+ entry rules, no security headers beyond M2 and M7 (no CSP, no HSTS), no app-wide JSON body parser, no request logging, no graceful shutdown, and no deployment configuration in the repo. The migration runner, seed loaders, reset tooling and CI test database now exist; schema v1 (T-013) exists. Known residual race (accepted): a concurrent request on the old session id that modifies its session can write the row back after logout or a `loadUser` regeneration (`touch` is update-only, so the window is narrow).

## 11. Verification

How this inventory was built (2026-11-17; database sections re-verified against the code for T-009 on 2026-12-02 by reading `src/models/db.js`, `server.js`, `database/**`, `test-db/**`, `package.json`, `package-lock.json`, `docker-compose.yml` and `.github/workflows/checks.yml`, and grepping them for `process.env` and `export`):
- **Routes:** read `src/routes/index.js` and every `app.use` / `app.set` / `app.engine` / `app.disable` in `src/app.js`. Grepped `src/` and `server.js` for `router.`, `app.`, `Router(` and `.use(`. No other mounts exist.
- **Env vars:** grepped `server.js`, `src/` and `views/` (moved to `src/views/` in T-012) for `process.env`. `pg`'s implicit vars were read from `node_modules/pg/lib/connection-parameters.js`, `defaults.js`, `client.js` and `node_modules/pgpass/lib/helper.js`.
- **Exports:** grepped `src/` for `export`. Pool defaults were read from `node_modules/pg-pool/index.js`.
- **Templates and CSS:** read every file in `views/` (moved to `src/views/` in T-012) and grepped `public/css/styles.css` for class selectors.
- **Absences:** checked for `**/*.sql`, `CREATE TABLE`, `cron`, `EventEmitter`, `fetch(` and flag patterns outside `node_modules`. None found.
- **Versions and licenses:** read `package-lock.json`.
- **Runtime behaviour:** started the app on a random port and sent `OPTIONS /`, `OPTIONS /health`, `GET /css`, `GET /css/styles.css`, `POST /` and `GET /nope`, checking status, `Cache-Control`, `Allow`, `Location` and `X-Powered-By` (results under § 1). `pg` timeout behaviour was checked in `node_modules/pg/lib/client.js:116` and `connection-parameters.js:143-150`.
- The five reviewers re-checked these claims against the source in the T-001 build review (`tasks/T-001.5.md`).
- **T-004 (2026-11-18):** every **Guarded by** was written from the test files in `test/`. A probe found that body-parser error pages (400/413/415) had no `Cache-Control`; the guarding tests were run and failed before the `errorHandler` fix, then passed (`tasks/T-004.md`).

---

**Update this doc when** any of these change: `src/app.js`, `src/routes/**`, `src/controllers/**`, `src/middleware/**`, `src/models/**`, `server.js`, `src/views/**`, the class names in `public/css/**`, any file added to `public/`, `package.json` (scripts, engines, type, dependencies), `.env.example`, `test/setup.js` or `test/helpers/**`, a test named in a **Guarded by** being renamed or removed, any new `process.env` read, any new SQL, table or migration, any new outbound call, job, event or flag, or the Cloudflare or origin setup. A change to a contract and the update to this file belong in one pull request (`AGENTS.md` § 8).
