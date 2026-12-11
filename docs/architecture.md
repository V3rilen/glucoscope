# Architecture — Glucoscope

> **Status:** **descriptive** of the code on `main` (refreshed in T-031). Sections marked **Planned** describe owner decisions recorded in `PROJECT_PLAN.md` that are not built yet. Facts found in neither the code nor the plan are written `UNKNOWN — needs human confirmation`, each with a follow-up task.
>
> Exact contracts (routes, env vars, signatures, invariants) live in [`contracts.md`](./contracts.md). This file explains the shape of the system and why it is that way.

## 1. Overview

Glucoscope is a self-hosted, server-rendered web app for viewing blood glucose data from a CGM (uploaded by xDrip+) and sharing it with caregivers (`PROJECT_PLAN.md` § 1). It is a CSE 340 final project.

**What exists today:** a single Node.js process running an Express 5 app that renders LiquidJS templates and holds a PostgreSQL connection pool. Verified against `src/routes/*.js`, `src/middleware/session.js`, `src/models/*.js` and `database/migrations/` (T-031). It serves:

- **Accounts and sessions:** register, sign in and sign out (`routes/auth.js`); passwords hashed with `bcryptjs` (`models/userModel.js`); `express-session` with a PostgreSQL store, a 7-day rolling cookie that is `httpOnly`, `SameSite=Lax` and `secure` in production (`middleware/session.js`, ADR 0003); an account page with a per-user time zone and an xDrip+ upload secret (`routes/account.js`).
- **Roles:** `admin`, `clinician` and `user` (seeded in `database/seed.sql`), enforced by `requireLogin`, `requireRole` and `requirePatientAccess` (`middleware/`). Health data is shown only to its owner and to someone with an accepted care link; no role bypasses that (`middleware/patientAccess.js`).
- **xDrip+ endpoint:** `POST /api/v1/entries`, authenticated by the per-user upload secret and mounted above the form parser and the session (`routes/api.js`, `src/app.js`, ADR 0004).
- **Dashboard and readings:** a patient dashboard with the current reading, an SVG chart and basic stats (`routes/dashboard.js`), a paginated list of manual fingerstick readings, with add, edit and delete by the owner (`routes/readings.js`).
- **Sharing:** patients invite caregivers and clinicians send care-link requests; each link moves through pending, accepted, declined, cancelled or revoked with a history, and an accepted link gives read-only access plus day comments (`routes/sharing.js`, `routes/comments.js`, `models/careLinkModel.js`).
- **Articles:** admin-written Markdown articles at `/articles`, which signed-in users can save and like and clinicians can recommend to patients (`routes/articles.js`).
- **Support tickets:** users file bug, feature and help tickets at `/support`; admins answer them at `/admin/tickets` and move them through open, in progress, completed or won't complete (`routes/tickets.js`, `routes/admin.js`, `models/ticketModel.js`).
- **Admin:** user list, role change, disable, enable, upload-secret revoke and account delete under `/admin/users`, and the site defaults at `/admin/settings` (`routes/admin.js`).
- **Also:** a landing page at `/`, `GET /health`, one stylesheet, and 404 and error pages.

The `events` and `event_types` tables exist (`database/migrations/`) but no code reads or writes them.

### Components (all in one process)

| Component | Path | Responsibility |
|---|---|---|
| Entry point | `server.js` | Awaits `waitForDatabase()`, then reads `PORT` and calls `app.listen`. On a startup failure it prints the cause and a `Next:` step and exits 1 without listening. |
| App setup | `src/app.js` | View engine, global middleware, route mount, error handlers. Exported without `listen` so tests can import it. |
| Routes | `src/routes/index.js`, `auth.js`, `account.js`, `dashboard.js`, `readings.js`, `admin.js`, `sharing.js`, `comments.js`, `articles.js` (T-023), `tickets.js` (T-028), `api.js` | Map URLs to controllers. No logic. |
| Controllers | `src/controllers/*.js` (home, auth, account, dashboard, readings, admin, sharing, comments, articles, tickets, api) | Handle requests, call models, render views |
| Pure helpers | `src/lib/` (`xdripEntries.js`, `time.js`, `chart.js`, `markdown.js`) | No I/O: article Markdown to safe HTML (T-023, the XSS boundary for I2's one exception), xDrip+ entry parsing, time zones and ranges (and reading a form's local time in a zone, T-020), the dashboard chart (numbers and labels; the template writes the SVG) |
| Models | `src/models/db.js` | PostgreSQL pool, `query`, `checkConnection`, `withClient`, `waitForDatabase`, `DatabaseStartupError` (`contracts.md` § 5) |
| Middleware | `src/middleware/` (`auth.js`, `errorHandler.js`, `flash.js`, `loadUser.js`, `patientAccess.js`, `session.js`, `uploadAuth.js`, `validation/`) | Sign-in and role guards, patient-access check, session, flash messages, current-user loading, xDrip+ upload-secret check, form validation rules, and the 404 and global error handlers |
| Views | `src/views/layouts`, `src/views/pages`, `src/views/partials` | LiquidJS templates. All HTML is rendered on the server. |
| Static assets | `public/` | Served at the site root. Today only `css/styles.css`. |
| Operator CLIs (separate processes) | `database/migrate.js`, `database/seed.js`, `database/reset.js`, `database/lib/` | `db:migrate`, `db:seed`, `db:reset`: run by hand, never by the app (`contracts.md` § 5). SQL lives in `database/migrations/`, `database/seed.sql`, `database/seed-test.sql`. |
| Database setup | `docker-compose.yml`, `database/docker-init/` | Dev PostgreSQL 17.11; creates `glucoscope_app` and `glucoscope_test` on a new volume |

This is the MVC layout the owner chose (`PROJECT_PLAN.md` § 9, § 13 "Folder structure"). `PROJECT_PLAN.md` § 13 names `src/utils/` for helpers; the code uses `src/lib/` instead (T-018, T-019).

### Request flow

```
Browser ──HTTPS──▶ Cloudflare edge ──(origin link: UNKNOWN, T-006)──▶ Node/Express (this repo) ──TCP──▶ PostgreSQL
                                                         │
             static (public/) ◀── M5 ── urlencoded ── no-store ── routes ── 404 ── error handler
```

A request passes through the middleware chain in `contracts.md` § 2. Static files are answered first. Everything else gets `Cache-Control: private, no-store`, then reaches a route or the 404 handler. Any error ends in the global error handler, which always renders HTML and sets the same `Cache-Control` itself, because errors from the form parser or static files never pass the `no-store` middleware.

## 2. Trust boundaries and security model

### Data classification
- **Health data** (`glucose_readings` and `events`, tables created by T-013; since T-018 the xDrip+ upload writes `glucose_readings`; since T-022 day comments are written to `day_comments`) is **sensitive**. The owner's rule is that admins never see it (`PROJECT_PLAN.md` § 3; `contracts.md` § 9 I8).
- **Personal account data** (`users.email`, `display_name`, `timezone`; table created by T-013, written since T-015): this is PII.
- **Public site content** (T-023): `articles` (written by admins, readable by anyone once published). Who saved or liked an article (`article_saves`, `article_likes`) is personal: shown only to that user; everyone else, admins included, sees counts (`data-model.md` § 2). A clinician's recommendations to a linked patient (`article_recommendations`, T-024) are personal: the list is the patient's; the clinician sees only whether a linked patient already has an article.
- **Support tickets** (T-028): `support_tickets`, `ticket_messages`, `ticket_history`. Free text a user chooses to send to the admins; personal, shown to the filer and to admins only (another user, admins on the user routes included, gets 404). It may hold anything the user types, so the form says admins will read it; it is not I8 health data (`data-model.md` § 2).
- **Credentials:** `DATABASE_URL` / `PGPASSWORD` today; `users.password_hash` and `session.sid` (a bearer credential) exist as columns from T-013; `users.upload_secret_hash` (T-018) holds only SHA-256 of the SHA-1 xDrip+ sends, never the secret (B4 below, ADR 0004).
- **Logs may contain sensitive data.** The global error handler still logs full error objects (`errorHandler.js:18`) and remains T-011 scope. Every other database path logs only a label and the error code (`contracts.md` § 9 I9): the migration, seed and reset CLIs, `withClient`, startup, and (owner-approved 2026-12-02) the pool listener and `checkConnection`. Real glucose data may be uploaded before T-011 only under the owner's exception (`PROJECT_PLAN.md` § 15, 2026-12-02): the owner's own xDrip+ data, on their dev database, backed up by hand. The `/api/v1` router never logs bodies, headers or error messages (I12), and `apiErrorHandler` never forwards to the global handler. Where logs go and how long they are kept: T-006.
- **Backup files (planned, T-010) are a sensitive store.** They are full `pg_dump`s, so they hold every user's PII, credentials and health data. They are kept in `BACKUP_DIR`, outside the repo and not under `/tmp`, with the directory at mode 700 and each file at mode 600. The newest 5 are kept, and their contents are never logged. A deleted account stays in backups until those 5 rotate past it. See ADR 0002 § 6. Where `BACKUP_DIR` lives on the server, and how it is protected off the machine: T-006.
- **Database roles (decided, built in T-011):** `glucoscope_owner` owns the schema and is used only by the `db:*` scripts, through `MIGRATION_DATABASE_URL`, which sits in a separate env file the app never loads. The app connects as `glucoscope_app`, which can only read and write rows, so an SQL injection cannot `DROP` or `ALTER` tables. **Today (T-009):** the dev and CI setups create one role, `glucoscope_app` (`database/docker-init/01-create-app-user.sh`: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`), which **owns** the `glucoscope` and `glucoscope_test` databases and their `public` schemas, because `db:reset` must drop and recreate `public`. So today the app role can `DROP` tables; the split is T-011.
- **`schema_migrations`** holds file names, checksums and timestamps only: no PII (`data-model.md` § 2).
- **Cloudflare decrypts traffic at its edge**, so health data passes through a third party in readable form. The owner has accepted this, and it is to be disclosed in the README (`PROJECT_PLAN.md` § 8).

### Boundaries

| # | Boundary | Today |
|---|---|---|
| B1 | Browser → Cloudflare | HTTPS terminated at Cloudflare (owner decision, `PROJECT_PLAN.md` § 8). Cloudflare configuration is outside the repo. |
| B2 | Cloudflare → origin (Express) | `UNKNOWN — needs human confirmation` (T-006): Tunnel (`cloudflared`, recommended in the plan) or proxied DNS with port forwarding; SSL mode (plan: Full (strict), never Flexible); whether the origin accepts **only** Cloudflare traffic. The app trusts one proxy hop in production (`trust proxy = 1`). A public dev instance (below) reaches the app through an HTTPS tunnel to its local port; that tunnel's settings are outside the repo. |
| B3 | Express → PostgreSQL | TCP using `DATABASE_URL`. No SSL is configured in code; `PGSSLMODE` decides it if set (`contracts.md` § 7.2). The plan says PostgreSQL listens on localhost only, using a non-superuser app role (`PROJECT_PLAN.md` § 8). **Whether that is true on the server is `UNKNOWN` (T-006).** Plaintext DB traffic is acceptable only if PostgreSQL is loopback-only. |
| B5 | Operator CLIs (`db:migrate`, `db:seed`, `db:reset`) → PostgreSQL | Run by hand from a shell that holds `DATABASE_URL` (today the app role; `MIGRATION_DATABASE_URL` and the owner role are T-011). `db:reset` is **destructive**. Its guards are name-based: `NODE_ENV` must be `development` or `test`, `--yes` must be given, and the database must be `glucoscope` or `glucoscope_test` by URL and by `current_database()` on the working client (`contracts.md` § 5). |
| B6 | Developer machine → dev PostgreSQL (`docker-compose.yml`) | Published on `127.0.0.1:5432` only. Holds dev and fixture data, plus the owner's own real readings under the owner exception (`PROJECT_PLAN.md` § 15); never another person's data. `glucoscope_test` lives in the same server. `.env` holds the `postgres` superuser password (`POSTGRES_PASSWORD`) next to `DATABASE_URL`. |
| B7 | CI runner → PostgreSQL service | A short-lived `postgres:17.11` container, digest-pinned, per CI run. Its passwords are committed throwaway values (`ci-throwaway-not-a-secret`, `ci-app-throwaway-not-a-secret`); no repository secret is used and the job has `contents: read` only. `test:db` runs as `glucoscope_app`, never as the superuser. |
| B4 | xDrip+ → `/api/v1/entries` (T-018) | Machine-to-machine JSON over HTTPS. The user enters `https://SECRET@host/api/v1/` in xDrip+, which sends `api-secret: <SHA-1 of SECRET, 40 hex>` on every request. The secret is 128 random bits; the database stores only SHA-256 of that SHA-1 (deterministic, so indexed; no salt is needed for a random secret), so a database read gives no upload rights. Router mounted above the form parser and the session; the secret is checked before any body is parsed. Threat model below; [ADR 0004](./decisions/0004-xdrip-upload-secret.md). **Dev exposure:** the phone reaches a public dev instance over HTTPS (see *Public dev instance* below); never plain HTTP on the LAN. |

### Public dev instance (owner decision, 2026-12-08)

The dev app may be served on a public HTTPS address through a reverse proxy or tunnel to its local port. The **whole site** is reachable, not only `/api/v1/` (the `/api/v1`-only route planned for the T-018 phone test was never used). Anyone on the internet can reach `/login`, `/register` (open unless `site_settings.registration_open` is false) and `/health`. Rules for such an instance:

- **Run it with `NODE_ENV=production`.** In development, a 500 page shows the stack trace (I1, `src/middleware/errorHandler.js:28`), the session cookie is not `Secure` (`src/middleware/session.js:17`), and the proxy is not trusted (`src/app.js:35`). In production mode, express-session sets the cookie only when `req.secure` is true, so sign-in works only through the HTTPS address (the proxy or tunnel must send `X-Forwarded-Proto: https`), not over `http://localhost`.
- **Close registration** (`site_settings.registration_open = false`, README) once the owner's account exists, so no one else can sign up.
- **Recommended: keep the local port unreachable from other machines** (for example, a firewall rule that allows it only from the machine itself; the tunnel connects locally). `server.js:11` listens on every interface, so a client on the same network can skip the HTTPS address. Two effects: that client's password, session cookie and xDrip+ `api-secret` header (a reusable credential) cross the network as plain HTTP, which matters on a shared network and little on a trusted home one; and, with `trust proxy` on, it can fake `X-Forwarded-*` headers (B2 spoofing row). Today a faked `X-Forwarded-Proto: https` only makes `req.secure` true, so that client gets its own session cookie over plain HTTP; the app never reads `req.ip`, so a faked client IP does nothing yet. It matters once anything keys on the client IP, such as rate limiting by IP ([T-016](../tasks/T-016.md)).
- **No rate limiting** ([T-016](../tasks/T-016.md) not built): password guessing, registration and upload floods are unthrottled.
- **Data:** only the owner's own readings, under the owner exception (`PROJECT_PLAN.md` § 15). No other person's data until T-010 and T-011 are done.

### Threats per boundary (STRIDE, short form)

| Boundary | Threat | Current mitigation | Gap |
|---|---|---|---|
| B1 | Information disclosure (caching) | `Cache-Control: private, no-store` on every non-static response (`src/app.js:45-48`), and on every error page by the error handler itself (`src/middleware/errorHandler.js:22`) | Cloudflare cache rules are outside the repo: `UNKNOWN` (T-006). Static files and the directory redirect are cacheable (`public, max-age=0`); this is safe only while `public/` holds no user data. |
| B1 | Information disclosure (errors) | Stack traces hidden when `NODE_ENV=production` (`errorHandler.js:28`) | Depends on I1 (`contracts.md` § 9) being set on the server |
| B1 | Tampering / XSS | Liquid `outputEscape: 'escape'` (`src/app.js:21`). T-023's one `| raw` (the article body) is markdown-it output with `html: false` (typed HTML escaped), images off, `linkify` off and its default link validation (`javascript:`, `vbscript:`, `file:` and `data:` refused, except `data:` raster-image types, which can't run script); `test/markdown.test.js` keeps `| raw` to that one template (`contracts.md` § 9 I2) | No CSP. Article bodies are admin-authored content shown to every visitor, signed out included: a compromised or careless admin can publish phishing links (not script). A forged admin `POST` could do the same (ADR 0003's accepted gaps); ADR 0003's assumption of no same-site XSS now also depends on the Markdown options staying as they are |
| B1 | Elevation / information disclosure: another user's health data (I8) | `requirePatientAccess` on every health-data route: the owner, or (T-022) a caregiver with an `accepted` care link to an active patient; no role bypass; every refusal a 404 with no health-data query; controllers read through `req.patient.id` (T-019); the fingerstick routes R18–R23 too, with writes scoped by `user_id` and `source = 'manual'`, so CGM rows stay read-only (T-020); `requireOwner` keeps R19–R23 owner-only, before any validation (T-022); day comments (R38–R42) are scoped by `patient_id` and their edit/delete rules are in the SQL (T-022). A revoke takes effect on the caregiver's next request (I3: nothing cached) | The `req.patient.id` rule is review only. A caregiver sees the patient's display name and readings by design; who has access is visible to the patient on `/sharing` |
| B1 | Spoofing / elevation | Sessions in PostgreSQL (`express-session` + `connect-pg-simple`); passwords hashed with bcryptjs cost 12, 8–72 bytes; session id regenerated on sign-in, registration, logout and when a user is deactivated or deleted; `users.is_active` and the role are read from the database on every signed-in request; the role is chosen by the server at registration; cookie `HttpOnly`, `SameSite=Lax`, `Secure` in production; `SESSION_SECRET` is checked at startup; `/admin` (T-017) is gated by `requireRole('admin')` before any other check, using the role `loadUser` reads, and an admin cannot change, disable or delete their own account; T-023's admin article routes (R47–R51) sit outside `/admin` and are gated per route by `adminOnly = requireRole('admin')` first (`src/routes/articles.js`), covered by `test-db/articles.test.js` AC3 | The first admin is made by a `psql` command (README). No password reset, no MFA (T-015 out of scope). No audit log of admin actions: a stolen admin session can disable or delete accounts with no record (accepted, T-017). Two admins demoting each other at the same instant could leave none (recovery: the README `psql` command) |
| B1 | Tampering / CSRF | Explicit `SameSite=Lax` on every cookie; no state change on `GET` (`contracts.md` § 9 I11; [ADR 0003](./decisions/0003-csrf-samesite-only.md)) | No tokens: old browsers, same-site (sibling subdomain) attackers, and login/register CSRF are accepted gaps. Since T-017 the admin POSTs (R26–R30, including account delete) rely on the same `SameSite=Lax` protection. **Since T-022 a CSRF can disclose data:** a forged `POST /sharing/invites` (R32) naming the attacker's email, which they then accept, gives them ongoing read access to the victim's health data. The owner accepted this on 2026-12-08 (option B: document only, no `Origin`/`Sec-Fetch-Site` check; ADR 0003 note). The patient's "People who can see my data" list on `/sharing` is how it is spotted and stopped |
| B1 | Tampering / XSS: user-written ticket text shown to admins (T-028) | Ticket subjects and messages are written by any signed-in user and rendered on the admin pages (R63, R64), so they are a stored-XSS path aimed at the most privileged role. Control: default output escaping (I2); no `| raw` and no `newline_to_br` (line breaks come from CSS `white-space: pre-line`); `test/markdown.test.js` keeps `| raw` to one template. The admin routes sit behind the `/admin` gate; the user routes always scope by `req.user.id`, so another user's ticket is a 404 for any role | No CSP. A user can put phishing links in plain text (not clickable). A forged cross-site POST is limited to ADR 0003's gaps: it could file a ticket, post a reply or change a ticket's status as the victim, never read one (ADR 0003 note 6). Ticket filing is unthrottled until T-016 (optional) |
| B1 | Tampering / elevation: the site defaults (T-027) | `POST /admin/settings` (R57) sits behind the `requireRole('admin')` gate, runs strict validation that mirrors the `site_settings` CHECKs before any query, passes six named values (never `req.body`) to one parameterised `UPDATE … WHERE id = 1`, and uses fixed flash copy | A forged cross-site POST is limited to the ADR 0003 gaps; it could open registration or move the thresholds the dashboard uses. No audit log of admin changes |
| B1 | Brute force / enumeration / bcrypt CPU exhaustion | One generic login failure message; one `compare` even for unknown emails | **No rate limiting until [T-016](../tasks/T-016.md)**, which blocks production deploy. Registration reveals whether an email exists (accepted). The invite form (R32, T-022) replies the same way for every email, but a created link then appears on the inviter's `/sharing` list, revealing that the account exists (accepted, same as registration); the invitee's name stays hidden until they accept. Invites are unthrottled until T-016 (an invitee can decline repeated invites) |
| B1 | Denial of service (storage): anonymous `session` rows | Rows only when a flash is set for a signed-out visitor (the `requireLogin` redirect, logout, the `loadUser` regeneration); pruned every 15 minutes after their 7-day lifetime | Unthrottled until T-016 |
| B1 | Denial of service | Cloudflare in front (owner decision); urlencoded body limit 100 kb | No rate limiting (T-016, `PROJECT_PLAN.md` § 8). `/health` runs a DB query per call and is public. |
| B4 | Spoofing | 128-bit secret; Replace revokes the old one at once; inactive users refused (`AND is_active`); the secret page names the account (login CSRF, ADR 0003 gap 3) | A stolen phone or xDrip+ export lets someone upload until Replace |
| B4 | Tampering | Readings bounds-checked to the schema's CHECKs; only the secret holder can write CGM rows, and only to their own account (the signed-in owner can also write fingerstick rows through B1, T-020) | A secret holder can forge readings (accepted: the holder is the uploader) |
| B4 | Repudiation | One count-only log line per upload (`xdrip upload user=<id> inserted=n duplicates=d skipped=s`) | No audit row |
| B4 | Information disclosure | Replies carry counts only; the header, bodies, query strings and error messages are never logged (I12); every reply `no-store` | SHA-1 is xDrip+'s protocol; Cloudflare sees the header |
| B4 | Denial of service | Secret checked before parsing; `express.json` 1 MB after inflation (a gzip bomb is bounded); a bad secret costs one indexed query; a malformed one none | **Until [T-016](../tasks/T-016.md):** no rate limit, no per-user quota, and each unauthenticated 404 writes a log line. T-016 should add a per-secret limit as well as per-IP |
| B4 | Elevation | The API never reads or sets the session (mounted above it); no CORS (I11 (3), (4)) | — |
| B2 | Spoofing (bypassing Cloudflare to reach the origin directly) | — | `UNKNOWN` (T-006). If the origin is reachable directly, `trust proxy` lets a client forge `X-Forwarded-*`. |
| B2 | Information disclosure | — | Origin TLS / SSL mode `UNKNOWN` (T-006) |
| B3 | Information disclosure / tampering | Parameterized-query rule (`db.js:23`) | DB TLS off unless `PGSSLMODE` is set. Loopback-only and role privileges `UNKNOWN` (T-006). |
| B5 | Tampering / denial of service (data loss): `db:reset --yes` run against production | `NODE_ENV` and `--yes`, checked before connecting; the database-name allowlist, checked by URL and by `current_database()` on the client that does the work | **Known limit (ADR-settled, handed to T-006):** production will likely also be named `glucoscope`, and `--env-file-if-exists` never overrides the shell, so `NODE_ENV=development npm run db:reset -- --yes` on the production host passes every guard. T-006 must use a different production database name or add a row-count guard once `users` exists. |
| B5 | Tampering: two `db:*` runs at once | One session-level advisory lock, key `739184203`, taken by every CLI (`contracts.md` § 5) | T-010's `db:restore` must take the same key. |
| B5 | Information disclosure (logs) | CLIs print only file names, counts, codes and labels (I9) | — |
| B5 | Tampering: a migration that is not what was reviewed | SHA-256 checksum per applied file; renamed, missing and out-of-order files refused; `-- migrate:destructive` needs `--confirm-destructive` | No backup before migrating until T-010 (acceptable: no production data before T-006). |
| B6 | Elevation: the dev app process holds the superuser password | Loopback-only port; dev and fixture data plus the owner's own readings (`PROJECT_PLAN.md` § 15) | **Known dev limit:** `npm start` loads `.env`, which holds `POSTGRES_PASSWORD`. T-006 must not do this in production (the app env must hold only the app role's URL). A public dev instance (above) faces the internet with that password loaded; accepted until T-011. |
| B6, B5 | Tampering: `test:db` run against the dev database | `test:db` runs four guards (parsed name `glucoscope_test`, `TEST_DATABASE_URL` differs from `DATABASE_URL`, `NODE_ENV` not `production`, `current_database()` is `glucoscope_test`) before any `DROP` and before spawning any CLI; CLI fixtures live in a temporary folder (`GLUCOSCOPE_DB_FIXTURE_DIR`, honoured only when `NODE_ENV=test`) | — |
| B7 | Information disclosure (credential leak) | Only committed throwaway passwords; values pass through `env:`, never `${{ }}` inside `run:` and never on the host argv | Inside the container, `01-create-app-user.sh` passes the app password on psql's argv (visible to `ps` there); accepted for throwaway and dev credentials. |
| All | Repudiation | — | No request or audit logging, and no auth audit log (sign-ins, sign-outs and failures are not recorded). Only ≥500 errors and pool errors go to stderr. |

### Identity and secrets
- Identity (T-015): session-based auth (`express-session`, bcryptjs, PostgreSQL session store via `connect-pg-simple`); roles `admin`, `clinician`, `user`; `requireRole` gates the admin pages (T-017), and no role grants access to health data (I8); caregiving is a `care_links` relationship (T-022): an accepted link, not a role, grants a caregiver read access and day comments; a link with a clinician is sent by the clinician and accepted by the patient (T-025, `care_links.invited_by`) (`PROJECT_PLAN.md` § 3–5). `/account` shows the user's email, under `no-store` (I3).
- Secrets live in environment variables, loaded from a gitignored `.env` (`.gitignore`, `.env.example`, `package.json` scripts). There is no secret manager. The pre-commit hook and CI scan for common token formats (`.githooks/pre-commit`, `scripts/ci-checks.sh`).

### Absent controls
See `contracts.md` § 10: no rate limiting (T-016), CSRF tokens (ADR 0003), password reset, auth audit log, CSP or HSTS, or request logging. The `secure` session cookie in production depends on `trust proxy` (M4).

## 3. Failure modes

| Failure | Behaviour | Evidence |
|---|---|---|
| DB refuses connections | Pages that don't query the DB still work once the app is running. `/health` → 503 `{"status":"unavailable"}`. At startup, `waitForDatabase()` retries and the server does not listen until it succeeds. | `homeController.js`, `src/models/db.js`, `server.js` |
| DB host unreachable, or accepts TCP and never replies | `connectionTimeoutMillis: 5000` bounds each connection and pool-queue wait, so a running app answers `/health` with 503 within about 5 seconds (the hang recorded in T-006 is fixed). At startup, permanent errors exit 1 at once; others retry up to 10 attempts with 2-second delays, up to approximately 68 seconds, then exit 1. | `src/models/db.js`; `server.js`; `contracts.md` § 1 R2; `test-db/healthTimeout.test.js`, `test-db/server.test.js` |
| All pool clients busy | A further `query()` waits at most 5 seconds, then rejects (500 through the error handler); `/health` returns 503 | `src/models/db.js`; `contracts.md` § 1 R2 |
| A migration fails | Default file: its transaction is rolled back, nothing is recorded, the CLI prints the file name, the code and a `Next:` line, and exits 1. A `-- migrate:no-transaction` file may leave changes behind (an invalid index is refused by the next run until it is dropped). | `database/lib/migrator.js`; `data-model.md` § 6 |
| `db:reset` fails | With no no-transaction migration pending, the whole reset is one transaction and the database is left exactly as it was. Otherwise the drop and create were committed first and the database is left part-built; rerun the reset. | `database/reset.js`; `test-db/cli.test.js` |
| Another `db:*` run holds the lock | The second run prints "Waiting for another db:* run to finish..." and blocks until the first finishes | `database/lib/lock.js` |
| The error page itself fails to render | Express's built-in final handler responds, with a stack trace unless `NODE_ENV=production` | Express 5 default behaviour; `contracts.md` § 3.3 |
| Idle pool client errors (for example a DB restart) | Logged as a safe label and SQLSTATE code, and the process keeps running | `src/models/db.js` |
| xDrip+ upload fails (DB error) | JSON 500 `{"error":"server error"}`, `api error <code>` logged; xDrip+ retries later and `ON CONFLICT` absorbs the resend. A rejected (4xx) upload may be retried by xDrip+ forever | `src/controllers/apiController.js`; `contracts.md` § 3.4 |
| `/account` form left open while the user row changes | Any `UPDATE users` moves `updated_at`, so Create/Replace returns 409 "already created" and changes nothing; the user reloads `/account` | `src/models/uploadSecretModel.js`; `data-model.md` § 2 `users` |
| Uncaught error in a handler | Express 5 forwards sync throws and rejected promises to `errorHandler` → HTML error page (500), full error logged | `errorHandler.js` |
| `listen` fails (port in use) | Throws, and the process exits | `server.js:8-9` |
| Process crash or reboot | Planned: a system service or PM2 restarts it (`PROJECT_PLAN.md` § 8). **What is installed is `UNKNOWN` (T-006).** | — |
| Shutdown | No graceful shutdown hook. The pool is never ended. | `server.js` |

Logging is `console.log` / `console.error` to stdout and stderr only. The pool listener and `checkConnection()` log a safe label and SQLSTATE code; only the global `errorHandler` still logs full error objects, remaining T-011 scope. Where logs go on the server is `UNKNOWN` (T-006).

## 4. Cost shape

- One self-hosted machine runs both Node and PostgreSQL, with Cloudflare in front (`PROJECT_PLAN.md` § 1, § 8). All runtime dependencies are open source (§ 5.2). No paid service is referenced in the repo.
- Hardware, power and the Cloudflare plan or tier are `UNKNOWN — needs human confirmation`, and not material to code changes.
- Expected data growth is about 288 CGM readings per user per day, about 105k per year (`PROJECT_PLAN.md` § 9). This is a planning estimate.

## 5. Stack

### 5.1 Choices (why and alternatives: [ADR 0001](./decisions/0001-foundational-stack.md))

| Layer | Choice | Status | Why (from `PROJECT_PLAN.md` § 2) |
|---|---|---|---|
| Language / modules | JavaScript, **ESM only** (`"type": "module"`) | in code | Course rubric forbids `require` |
| Runtime | Node.js **≥ 22.9.0** (`engines`) | in code | `--env-file-if-exists`, `import.meta.dirname` |
| Framework | Express **5.3.0** | in code | Course requirement |
| Views | LiquidJS **10.30.1**, server-rendered, no client framework | in code | Course allows EJS or Liquid; rubric requires SSR |
| Charts | Server-generated inline SVG, no client chart library | in use (`src/lib/chart.js`, T-019) | Keeps everything SSR |
| Database | PostgreSQL via `pg` **8.23.1** | driver in code, no schema yet | `TIMESTAMPTZ`, window and percentile functions, `ON CONFLICT`, constraints |
| Auth | `express-session` + `bcryptjs` + `connect-pg-simple` (+ `express-validator`) | **installed (T-015)**; bcryptjs is pure JavaScript, the owner's choice over native `bcrypt` | Rubric requires sessions, not JWT |
| Package manager | npm (`package-lock.json`, lockfileVersion 3) | in code | — |
| Hosting | Self-hosted machine behind Cloudflare | decided; live deploy `UNKNOWN` (T-006) | Instructor allows any host |
| Secrets | `.env` file + environment variables | in code | Simple single-host deploy |
| Test runner | built-in `node:test` | in code (T-004, `npm test`) | No extra dependency |

### 5.2 Dependency inventory (from `package-lock.json`)
- **Direct runtime dependencies:** `express` 5.3.0 (MIT), `liquidjs` 10.30.1 (MIT), `pg` 8.23.1 (MIT). **Development dependency:** `pg-connection-string` 2.14.1 (MIT; same maintainers as `pg`), used by the database guards (owner call 4, T-009). `db:seed` and `db:reset` import it on the server too; an install without dev dependencies still has it, because `pg` 8.23.1 depends on the same range. Bump it only together with `pg`.
- **Full tree (as of T-009, not recounted since):** 81 packages. Licenses: 74 MIT, 6 ISC, 1 BSD-3-Clause. All are permissive.
- **Load-bearing (expensive to replace):** Express (every route and middleware), LiquidJS (every template), and PostgreSQL / `pg` (all planned data, SQL-specific features).
- **T-023:** `markdown-it` 15.0.3 (MIT), with `entities` 8.1.0 (BSD-2-Clause), `linkify-it` 6.1.0, `mdurl` 2.1.0, `punycode.js` 2.3.1, `uc.micro` 3.0.0 (MIT) and `argparse` 3.0.4 (PSF-2.0, used only by markdown-it's command-line tool). Actively maintained; no known high or critical advisory for 15.x (the old ReDoS, CVE-2022-21670, was fixed in 12.3.2). `npm audit --audit-level=high`: 0 vulnerabilities at the T-023 build (2026-12-09).
- **Vulnerability scanning:** `npm audit --audit-level=high` passed with zero vulnerabilities during the T-009 build. Version ranges in `package.json` are caret (`^`), and the lockfile pins exact versions.

## 6. Testing

### Levels

| Level | Tool | How it runs | Scope |
|---|---|---|---|
| Unit | `node:test` + `node:assert` | `npm test` | `src/models/db.js` exports (`test/db.test.js`); the error handler called directly (`test/errorHandler.test.js`) |
| Integration (HTTP) | `node:test` + `node:http` against the real app on `127.0.0.1`, random port | `npm test` | Every route and middleware contract in `contracts.md` §§ 1–4 (`test/app.test.js`, `test/app.production.test.js`); error handling through a test-only app built around the exported middleware (`test/errorHandler.test.js`) |
| DB integration | `node:test` against PostgreSQL | `npm run test:db` runs `test-db/` outside the `npm test` glob, one file at a time and without the tripwire, against `glucoscope_test`. The four test-database guards run before any `DROP` and before any CLI is spawned (`test-db/helpers/testDb.js`); spawned CLIs get an explicit env allowlist and fixtures in a temporary folder. Covers: the runner (validation, rollback, transaction escapes, no-transaction files, invalid indexes, destructive files, the lock), the spawned `db:migrate` / `db:seed` / `db:reset` (exit codes, refusals, atomic reset, I9 sentinels), the seed loader patterns, role and ownership, `withClient` (by backend process ID), startup (`server.js`, `waitForDatabase`) and the `/health` timeout on a silent host. CI runs it in the `scripts` job against a digest-pinned PostgreSQL 17.11 service. | Migrations, seeds, models and queries |
| End-to-end | — | not planned yet | — |

Each **Guarded by** entry in `contracts.md` names the test file that covers it.

### How it works (T-004)
- **`npm test`** = `node --import ./test/setup.js --test "test/**/*.test.js"`. It uses Node's built-in runner with no test dependency, and it does not load `.env`.
- **One process per file** (the runner's default). `src/app.js` reads `NODE_ENV` once, when it is imported, so production mode has its own file (`test/app.production.test.js`). Every file sets `NODE_ENV` itself before importing the app and restores it afterwards. A shell with `NODE_ENV=production` or a real `DATABASE_URL` does not change the results.
- **No real database.**
  - `test/helpers/db.js` `fakeDb(t, 'healthy' | 'failing' | handler)` replaces `pg.Pool.prototype.query`, which the pool in `src/models/db.js` inherits. No production code changes, and `t.mock` restores it after each test.
  - **Tripwire:** `test/setup.js`, preloaded into every test process, replaces `pg.Client.prototype.connect`, through which every real connection path goes. A global `afterEach` **fails** any test that reached it, even when app code swallows the error (as `checkConnection` does). `test/db.test.js` proves it counts a hit, and `test/tripwire.test.js` runs a deliberately bad test file (`test/fixtures/tripwire-hit.js`) in a child process and proves the hit **fails** it, on whatever Node version runs the suite. Limit: a hit from work that outlives its test is counted against the next test, so tests await every query.
- **HTTP:** `test/helpers/server.js` starts an app on a loopback port and sends raw requests with `node:http`, not `fetch`, because `fetch` percent-encodes `<` and would hide escaping bugs. It ignores a socket reset that arrives after a response (the 413 case), and closes all connections when the file ends.
- **Errors that no production route raises** (thrown, rejected, out-of-range `err.status`) are tested in a test-only app that borrows the real app's views and Liquid engine (`app.engines['.liquid']`; a test fails loudly if Express stops storing it there). Production routes are not changed to make errors testable.
- **Not guarded by a test**, and why (`contracts.md`): the `3000` default for `PORT` (`test-db/server.test.js` always passes a free port), the production template cache (not observable), the CSS class coupling and the "Not present" middleware list (review only), the rule that a `-- migrate:no-transaction` file holds one statement (PostgreSQL rejects only multi-statement `CREATE INDEX CONCURRENTLY`; the rest is Data Engineer review), and the rule that default migration files contain no transaction-control statements (the runner refuses a file that ends its transaction; review keeps them out), the pool's idle-client listener and the lock-cleanup log line (I9, review only: the pool is not exported, and the cleanup failure cannot be provoked from outside), plus a `db:reset` that fails after its no-transaction commit point (documented, `data-model.md` § 6).

**Flake policy:** a flaky test is a bug. Fix it or delete it. Never retry until green.

### Regression-safety check (`AGENTS.md` § 7 step 8), as it applies here
1. List every `contracts.md` entry your diff touches (routes, middleware order, env vars, exports, templates, invariants).
2. For each, find its **Guarded by** test file. If your change alters the contract, change the test in the same PR; if the entry has no test, add one or say in the review why none is possible.
3. Run `npm test`, `npm run test:db` (needs `TEST_DATABASE_URL`; `README.md`) and the gate suites (`sh scripts/test/run-all.sh`).
4. Update `contracts.md` in the same PR, and record the regression-safety line in the task's `## Review`.

## 7. Deployment

### Environments
The repo distinguishes only by `NODE_ENV` (`contracts.md` § 7.1).

| | Development (any `NODE_ENV` other than `production`) | Production (`NODE_ENV=production`) |
|---|---|---|
| Error pages | show the stack trace | hide the stack |
| `trust proxy` | off | `1` |
| Template cache | off | on |
| Start command | `npm run dev` (watch mode) | `npm start` |

No staging environment exists. Other differences (host, DB, Cloudflare) are outside the repo.

### Continuous Integration (as it is)
`.github/workflows/checks.yml`, which runs on every PR and on pushes to `main`/`master`:
- **`scripts` job:** shellcheck (pinned and checksummed) over the hooks, scripts and database init scripts, then `sh scripts/test/run-all.sh`. It has a PostgreSQL 17.11 service, digest-pinned, published on `127.0.0.1:5432` with a TCP healthcheck. After `npm test`, a step runs the repository's own `database/docker-init/*.sh` in the service container (creating `glucoscope_app` and `glucoscope_test`), then `npm run test:db` runs with `NODE_ENV=test` as `glucoscope_app`. `scripts/test/test-ci-wiring.sh` checks, each with failing fixtures: that the `scripts` job's `test:db` step sets `NODE_ENV: test` and a `TEST_DATABASE_URL` that names `glucoscope_test` and not the `postgres` user; that both init scripts run; that every service image is `postgres:17.N@sha256:<digest>` with the same tag as `docker-compose.yml`; and the TCP healthcheck. It also checks that `package.json`'s `test:db` script is the reviewed command and that `test-db/` holds at least 10 test files, because `node --test` exits 0 when its glob matches nothing. These catch drift, not a deliberate removal (see Limit).
- **`procedure` job:** `scripts/ci-checks.sh` / `scripts/ci-pr-checks.sh`. These check for placeholders, secrets, task IDs and the `/docs` consensus trailer.
- **App tests (T-004)** run in the `scripts` job, after the gate suites: `actions/setup-node` pinned by commit SHA (v7.1.0), Node **22.9.0** (the `engines` floor), its package cache **off** (a cache shared between PR and `main` runs could be poisoned), then `npm ci --ignore-scripts` and `npm test`. They sit in that job on purpose: its check is required, and a new job or a matrix would not be (a matrix renames the check). Which Node version production runs is T-006. The CI pin and the `engines` floor move together: a Node upgrade bumps both. setup-node downloads the Node binary **without a pinned checksum** (unlike shellcheck); the action itself is pinned by SHA.
- **Branch protection (confirmed 2026-11-18).** The ruleset `protection-main` is active on the default branch. Read through the GitHub API (`repos/V3rilen/glucoscope/rulesets`) after the owner set it up. It:
  - requires both checks, `shell scripts (lint + test)` and `procedure checks`, from the GitHub Actions app, and the branch must be up to date before merging
  - requires a pull request (0 approvals, since the owner is the only reviewer)
  - blocks force-pushes and branch deletion
  - has an empty bypass list
- **Limit:** a PR runs its **own** `checks.yml`, so a PR could remove the `npm test` or `npm run test:db` step and still pass. The gate scripts are protected (`ci-pr-checks.sh` runs the target branch's copy); these steps are not. Today's controls are that a `.github/` change is Risky tier and named in the PR summary (`AGENTS.md` § 8), and the owner's review. That review is a self-review in practice (the owner merges their own PRs with 0 required approvals). A mechanical check was [T-008](../tasks/T-008.md), cancelled (won't fix, owner, 2026-11-21).

### Release and rollback
- **How a release reaches production, the process manager, the `cloudflared` setup, where logs go, DB backups (`pg_dump` off-machine, test-restored; planned in `PROJECT_PLAN.md` § 8), and rollback:** all `UNKNOWN — needs human confirmation`, tracked in **[T-006](../tasks/T-006.md)**.
- **Owner decision (2026-11-17, `tasks/T-001.md`): no production deploy until T-006 lands.** T-006 depends on **T-010** (backup and restore), **T-011** (roles and I9) and **T-016** (rate limiting for login, registration and uploads, added by T-015).
- **Database changes (decided in T-005, [ADR 0002](./decisions/0002-database-migrations.md)):**
  - Migrations are forward-only. **The default rollback is the app, never the database.** Migrations follow expand-then-contract, so the previous release runs on the new schema.
  - Deploy order: `db:migrate`, which takes a full backup first (T-010), then `db:seed`, then restart the app. (T-018: a new app on the old schema returns 500 on `/account`, so the order matters; the previous app never selects `upload_secret_hash`, so it runs on the new schema. T-020: likewise, a new app before `0005` returns 500 (`42P10`) on saving a fingerstick; the previous app never writes manual rows. T-023: `0008` only adds tables, so the previous app runs on the new schema; a new app on the old schema returns 500 on `/articles`; `db:seed` adds the starter article. T-024: `0009` only adds a table; a new app on the old schema returns 500 on `/articles/recommended` and on a clinician's article page. T-025: `0010` only adds a column with a default, so the previous app runs on the new schema; a new app on the old schema returns 500 on `/sharing`. T-028: `0011` only adds tables, so the previous app runs on the new schema; a new app on the old schema returns 500 on `/support` and `/admin/tickets`. **Rolling the app back past T-025:** the previous app would let a clinician accept their own pending request, so stop the app, run `WITH u AS (UPDATE care_links SET status = 'cancelled' WHERE invited_by = 'caregiver' AND status = 'pending' RETURNING id, caregiver_id) INSERT INTO care_link_history (care_link_id, from_status, to_status, changed_by) SELECT id, 'pending', 'cancelled', caregiver_id FROM u`, then start the previous app. Those history rows show the operator's cancel as the clinician's own.)
  - **Last resort (not built; T-010):** `npm run db:restore -- --file <name> --yes`, with the app stopped. It returns the whole database to its state before the migration. Data written after the backup is lost; the owner accepted this on 2026-11-20. Afterwards, deploy the release that matches the migration version it prints, then start the app.
  - The production runbook belongs to T-006.
- Rollback for today's code (no schema) would be redeploying the previous commit. That is not tested, so it is not claimed as the procedure.

## 8. Verification

Checked on 2026-11-17: components from `git ls-files` (excluding `node_modules`); request flow and middleware from `src/app.js` line by line; failure modes from `src/models/db.js`, `src/controllers/homeController.js`, `src/middleware/errorHandler.js` and `server.js`; versions and licenses from `package-lock.json`; CI from `.github/workflows/checks.yml` and `scripts/test/run-all.sh`; owner decisions from `PROJECT_PLAN.md`. **T-004 (2026-11-18):** the app suite was rebuilt and passes. **T-005 (2026-11-20):** migration architecture and logging decisions were updated from ADR 0002. **T-009 (2026-12-02):** the runner, seeds, reset tooling, Docker/CI PostgreSQL setup and the B5–B7 threat model were checked against `database/`, `src/models/db.js`, `server.js`, `docker-compose.yml`, `.github/workflows/checks.yml`, `scripts/test/test-ci-wiring.sh` and `test-db/`. Results: `npm test` 65/65; `npm run test:db` 100/100 on repeated runs against a fresh `postgres:17.11` built from `database/docker-init/`, and the same under Node 22.9.0 (CI's version); `sh scripts/test/run-all.sh` all pass; shellcheck v0.10.0 clean; `npm audit --audit-level=high` reports zero vulnerabilities. Deliberately breaking each guarded behaviour (guards, `withClient` release rules, reset atomicity and confirmation, lock use, I9 output, startup order, the connection timeout) made a test fail every time. CI itself has not run yet; the first PR run is recorded in `tasks/T-009.md`.

---

**Update this doc when** any of these change: the files or directories under `src/`, `server.js`, `src/views/` layout structure, `public/`; `package.json` dependencies, engines or scripts; `package-lock.json` major versions or new licenses; `.github/workflows/**`; `test/setup.js`, `test/helpers/**` or the `npm test` script; the GitHub ruleset; deployment, Cloudflare, process manager, backup or rollback (T-006); a new trust boundary (for example `/api/v1/*`, which needs a threat model first); or a decision recorded in `docs/decisions/`.
