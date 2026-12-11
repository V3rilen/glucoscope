# 0003 — CSRF protection through `SameSite=Lax` only (no tokens)

- **Status:** accepted
- **Date:** 2026-12-02
- **Deciders:** the owner, who chose it in session on 2026-12-02 ("Big change, but i don't want to deal with forms expeiring and CSRF. Lets not do that for this project." then "SameSite=Lax only") and approved the plan ("approved, and 7 days"); the Architect and Verifier reviewed the plan change (`tasks/T-015.md` § Review).
- **Task:** T-015

## Context
T-015 adds forms that change state (`POST /register`, `/login`, `/logout`). The Architect's redline is to protect state-changing requests against cross-site request forgery. The plan first used a hand-written token check, which would have expired forms and needed a token in every form and a route-walker test. The owner did not want expiring forms or token plumbing in this project.

## Alternatives considered
- **A per-session CSRF token in every form (the first plan).** Strongest, works in old browsers. Costs form expiry, a hidden field everywhere and more code and tests. Rejected by the owner.
- **An `Origin`/`Referer` header check.** No expiring forms, covers old browsers, a few lines. Not chosen by the owner.
- **`SameSite=Lax` on the session cookie only (chosen).** Modern browsers do not send the cookie on a cross-site `POST`, so a forged form arrives signed out. No code beyond the cookie setting.

## Decision
The session cookie (`glucoscope.sid`) is `HttpOnly` with an **explicit** `SameSite=Lax`. There are no CSRF tokens. This is a recorded exception to the Architect's CSRF redline, accepted by the owner for this project.

**Invariants this relies on** (`contracts.md` § 9 I11):
1. No change to application state on `GET` or `HEAD`, ever, and no `method-override`. `Lax` **does** send the cookie on a top-level cross-site `GET`, so `GET /logout` is a 404 and every state-changing route is a `POST`. The only session side effects a `GET` may have are the rolling `expire` touch, writing or consuming a flash, and the `loadUser` regeneration.
2. Every `Set-Cookie` carries an explicit `SameSite=Lax` (or `Strict`), never `None`. Chrome's two-minute Lax-plus-POST allowance applies only to cookies with **no** `SameSite` attribute.
3. No CORS middleware and no `Access-Control-Allow-Credentials`.
4. Future non-browser endpoints (`/api/v1/entries`) authenticate with a header secret, never the session cookie.

## Consequences
- **Good:** no expiring forms, no token plumbing, less code. Tests pin the invariants (`test-db/auth.test.js`).
- **Bad / accepted gaps:**
  1. Browsers that ignore `SameSite` (old ones) get no protection.
  2. A same-site attacker (another app, or XSS, on a sibling subdomain of the same registrable domain) is not stopped by `Lax`. The production registrable domain is chosen in T-006; it must not be a shared or tunnel domain such as `trycloudflare.com`.
  3. **Login and register CSRF:** a cross-site `POST /login` with the attacker's own credentials needs no cookie, so a victim can be signed into the attacker's account (and `POST /register` likewise while registration is open). The header shows the signed-in display name on every page, which is the user's only cue.
  4. **Since T-022 (note, 2026-12-08): a CSRF can disclose data, not only change it.** A forged `POST /sharing/invites` naming the attacker's email, which the attacker then accepts, gives them ongoing read access to the victim's health data, through gaps 1 and 2 above. The owner chose to document this rather than add an `Origin`/`Sec-Fetch-Site` check (option B, `tasks/T-022.md`). The patient's "People who can see my data" list on `/sharing` shows every link and lets them stop it.

     **Since T-025 (note, 2026-12-10): a second path of the same class.** A clinician sends a real care-link request from their own session (R55), so they know its link id, then a forged `POST /sharing/links/<id>/accept` from the patient's browser (through gaps 1 and 2) accepts it and gives them read access. It needs a clinician account and one forged POST; the patient's list shows the link and lets them stop it. The owner chose to document it for now ("Lets document that we aren't doing it now, but with the intention of comming back to it later if we have time."); the fix, a `Sec-Fetch-Site` same-origin check, is optional [T-026](../../tasks/T-026.md).
  5. **Since T-027 (note, 2026-12-10): an admin write joins the exposed surface.** `POST /admin/settings` (R57) can open registration or change the site-wide thresholds, so through gaps 1 and 2 a forged POST aimed at a signed-in admin could do that. It needs an admin's session cookie to be sent, so `Lax` stops the ordinary cross-site case. The owner kept `SameSite=Lax` only; the optional T-026 check would close this too.
  6. **Since T-028 (note, 2026-12-11): support tickets.** Through gaps 1 and 2, a forged POST could file a ticket or post a reply as the victim (`POST /support`, R60, R62), or, aimed at a signed-in admin, change a ticket's status or reply (R65–R67). None of these reveals a ticket to the attacker. The optional T-026 check would close this too.

- **Revisit when:** a sibling-subdomain app appears; a state-changing action must survive a cross-site `GET`; any cookie-authenticated endpoint is called from another origin; or there are real users beyond the owner and graders.
- **Follow-ups:** the production domain check in T-006; optional T-026 (refuse cross-site form posts with a `Sec-Fetch-Site` check).

## Lenses (major decisions)
Value and cost: far cheaper than tokens. User: no expired forms. Maintainer: four written invariants and tests instead of a token layer. Scope and timing: removes work from a task that had grown. Conflict: security posture is weaker than tokens; the Architect accepted it as an owner-approved ADR with the gaps listed.
