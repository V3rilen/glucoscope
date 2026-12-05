# 0004 — xDrip+ upload secret and the `/api/v1` mount

- **Status:** accepted
- **Date:** 2026-12-05
- **Deciders:** owner; product, architect, engineer, data-engineer and verifier reviewers
- **Task:** T-018

## Context
xDrip+ uploads readings with the Nightscout REST protocol. The user enters `https://SECRET@host/api/v1/` as the Base URL, and xDrip+ sends `api-secret: <40-hex SHA-1 of SECRET>` on every request. There is no username, so the server must find the user from the header alone. `architecture.md` § 2 (B4) flagged that storing that SHA-1 as-is would make it work as a password: anyone who can read the database could upload as the user.

## Alternatives considered
- **Store the SHA-1 as-is:** simplest, but a dump, backup or SQL injection gives upload rights.
- **bcrypt the SHA-1 (like a password):** a salted slow hash cannot be indexed, so finding the user means comparing against every row on every upload.
- **A secret table with a public id in the URL plus a slow hash:** works, but xDrip+ only sends the secret, so the id would need a custom URL scheme. More code for no gain here.
- **SHA-256 of the SHA-1 (chosen, D1):** deterministic, so it can be indexed and looked up in one query; a database read gives nothing usable. No salt or slow hash is needed because the secret is 128 random bits (`crypto.randomBytes(16)`), not a human password, so it cannot be guessed offline.

## Decision
`users.upload_secret_hash` holds SHA-256 hex of the lowercase hex SHA-1 (`hashForStorage`, the only place it is computed). The plain secret is shown once, in the reply to the POST that created it. The API authenticates by the `api-secret` header only, never the session cookie. `app.use('/api/v1', apiRouter)` sits **above** the form parser and the session, and `express.json({ limit: '1mb' })` runs only on `POST /entries`, after the secret check.

**Why `express.json` is per route, unlike CSE 340:** the course pattern registers `express.json()` and `express.urlencoded()` app-wide at the top. Here that would parse up to 1 MB from anyone before we know who they are. Per-route placement means an unauthenticated request costs one header check and, at most, one indexed query.

**Reload guard:** the Create/Replace form carries `users.updated_at` (µs) as a version, and the `UPDATE` only applies when it still matches. A reload, double tap or old tab gets 409 "already created" and changes nothing. This depends on the `users_set_updated_at` trigger (`0001_initial_schema.sql:54`): any `UPDATE users` makes an open form stale, which is a harmless 409. Replace has a no-JavaScript `<details>` confirm step (owner, plan v2.2).

## Consequences
- **Good:** a database leak gives no upload rights; one indexed query per upload; the cookie can never authorize an upload (I11 (4), I12); no new dependencies.
- **Bad / costs:** SHA-1 is xDrip+'s protocol and Cloudflare sees the header. A stolen phone or xDrip+ export uploads until the user presses Replace. No rate limit or per-user quota until T-016.
- **Accepted gaps:** the above; unauthenticated 404s each write a log line until T-016; real data sits on the dev database under the owner's exception (`PROJECT_PLAN.md` § 15).
- **Revisit when:** T-016 lands (add a per-secret limit); a second API client or endpoint is added (treatments, devicestatus); more than one secret per user is needed (move to a table); the `users_set_updated_at` trigger changes.
- **Follow-ups:** T-016 (rate limiting, including per-secret).

## Lenses (major decisions)
- **Value and cost:** small change (one column, one index, one router), no dependency.
- **User:** one button, address shown once with setup steps; Replace has a confirm step.
- **Maintainer:** the hash lives in one model file; the mount position is a documented contract (`contracts.md` § 2 M5a).
- **Scope and timing:** only `POST /entries`; treatments and status endpoints wait for the real phone test. No conflicts between lenses.
