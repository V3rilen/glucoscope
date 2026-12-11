# Data Model — Glucoscope

> **Status: descriptive.** Schema v1 (T-013, 2026-12-02) created seven tables: `roles`, `users`, `glucose_readings`, `event_types`, `events`, `site_settings` (migration `0001`) and `session` (`0002`), plus `schema_migrations`, which the runner creates. Migration `0003` (T-018) adds `users.upload_secret_hash`; `0004` (T-019) changes the `users.timezone` default to `America/Denver`; `0005` (T-020) adds `glucose_readings_manual_unique`; `0006` (T-022) adds `care_links` and `care_link_history`, and `0007` (T-022) adds `day_comments`; `0008` (T-023) adds `articles`, `article_saves` and `article_likes`; `0009` (T-024) adds `article_recommendations`; `0010` (T-025) adds `care_links.invited_by`; `0011` (T-028) adds `support_tickets`, `ticket_messages` and `ticket_history`. Since T-015, application code reads and writes `users`, `roles`, `site_settings` and `session` (since T-017 an admin also updates and deletes `users` rows); since T-018 the xDrip+ upload inserts into `glucose_readings`; since T-019 the dashboard reads it; since T-020 the fingerstick pages read, insert, update and delete its `source = 'manual'` rows (`events` is not read yet); since T-022 the Sharing pages and `requirePatientAccess` read and write `care_links` and `care_link_history`, and the day pages read and write `day_comments`; since T-023 the article pages read and write `articles`, `article_saves` and `article_likes`; since T-024 clinicians write and patients read and delete `article_recommendations`; since T-028 any signed-in user writes and reads their own `support_tickets` and `ticket_messages`, and admins read all three ticket tables and write status changes and replies.

## 1. Datastore

| Item | Value | Source |
|---|---|---|
| Engine | PostgreSQL | `PROJECT_PLAN.md` § 2; `pg` dependency |
| Driver | `pg` 8.23.1 (`pg-pool` 3.14.0) | `package-lock.json` |
| Connection | one module-level `pg.Pool`, created when `src/models/db.js` is imported | `src/models/db.js:4` |
| Config | `connectionString: process.env.DATABASE_URL` only. Other fields come from `PG*` env vars or pg defaults. | `contracts.md` § 7 |
| Pool settings | `max` 10 (pg-pool default); `connectionTimeoutMillis` 5000, which bounds both connecting and waiting for a free pool slot; `allowExitOnIdle: true`, so the `db:*` CLIs exit when done (the server is kept alive by its listener); no explicit `ssl` | `src/models/db.js:4-8` |
| Lifecycle | connects lazily on first query; the `error` listener logs idle-client errors as a label and code only; **never ended** (no shutdown hook). The `db:*` CLIs check out one client through `withClient` (`contracts.md` § 5). | `db.js:19-21`; `server.js` |
| PostgreSQL server version | **Target: PostgreSQL 17** ([ADR 0002](./decisions/0002-database-migrations.md) § 8). The owner's dev container (`postgres:17` image, on the unmerged `wip/database-setup` branch) reported `17.11` on 2026-11-19. T-009 pins `postgres:17.11` in `docker-compose.yml` and, by digest, in CI; `test-ci-wiring.sh` checks the two tags match. Production: `UNKNOWN` (T-006). | `postgres --version` in the container, 2026-11-19 |
| DB role and privileges | **Decided** (ADR 0002 § 11, built in T-011): `glucoscope_owner` owns the schema and runs the `db:*` scripts; `glucoscope_app` serves requests with `SELECT`/`INSERT`/`UPDATE`/`DELETE` only. **Today (T-009, dev and CI only):** `database/docker-init/01-create-app-user.sh` creates `glucoscope_app` (`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`) and makes it the owner of the `glucoscope` database and its `public` schema; `02-create-test-db.sh` creates `glucoscope_test` owned by it and makes it the owner of that database's `public`. Owning `public` is what lets `db:reset` and the tests drop and recreate it. On the server: `UNKNOWN` (T-006). | `database/docker-init/*.sh`; `test-db/role.test.js` |
| Backups | **Decided** (ADR 0002 § 6, built in T-010): `db:migrate` takes a full `pg_dump` before applying pending migrations, and keeps the newest 5 in `BACKUP_DIR`. Scheduled off-machine backups are planned in `PROJECT_PLAN.md` § 8. Actual: `UNKNOWN` (T-006). | `PROJECT_PLAN.md` § 8; ADR 0002 |

## 2. Tables

### `public.schema_migrations` (T-009)
The only table repository code creates today. It is not a migration file: `ensureHistory()` (`database/lib/migrator.js`) creates it with `CREATE TABLE IF NOT EXISTS` at the start of every `db:migrate` and `db:reset` run.

| Column | Type | Constraints |
|---|---|---|
| `version` | `integer` | `PRIMARY KEY`, `CHECK (version BETWEEN 1 AND 9999)` (the file number; `0000` is refused before anything runs) |
| `filename` | `text` | `NOT NULL UNIQUE` |
| `checksum` | `text` | `NOT NULL`, `CHECK (checksum ~ '^[0-9a-f]{64}$')`: SHA-256 of the file's raw bytes |
| `applied_at` | `timestamptz` | `NOT NULL DEFAULT now()` |

- **PII:** none (file names, checksums, timestamps).
- **Written by:** `db:migrate` and `db:reset` only, one row per applied file, in the same transaction as the file (outside one for `-- migrate:no-transaction` files: recorded only after the file and the invalid-index check succeed).
- **Read by:** `db:migrate`, `db:seed` (refuses when it is missing or a file is pending), `db:reset`. Planned: `db:restore` (T-010) prints the version to redeploy; T-011's grants must **exclude writes to it** for `glucoscope_app`.
- **Guarded by:** `test-db/migrate.test.js` (`bootstrap creates schema_migrations with the reviewed constraints`).

### Schema v1 tables (T-013)

Created by `database/migrations/0001_initial_schema.sql` and `0002_session_table.sql`. The `glucoscope_app` role owns them until T-011; the migrations hold no `GRANT`, `OWNER TO` or role statements. Every `id` except `site_settings.id` and `session.sid` is `GENERATED ALWAYS AS IDENTITY`, so a fixture or restore that supplies explicit ids needs `OVERRIDING SYSTEM VALUE` (`pg_dump` output handles this itself). Table-level CHECKs are named (`users_target_both_or_neither`, `users_target_low_lt_high`, `site_settings_urgent_low_lt_target_low`, `site_settings_target_low_lt_high`, `site_settings_target_high_lt_urgent_high`) so error mapping can rely on the names. The `updated_at` triggers overwrite any hand-set value on every UPDATE. Guarded by `test-db/schema.test.js` (AC1–AC6) and `test-db/seed-real.test.js` (AC7–AC8).

**Functions:** `set_updated_at()` (trigger: sets `updated_at = now()`); `is_valid_timezone(tz text)` (`STABLE`, true when PostgreSQL accepts `tz` in `AT TIME ZONE`; it accepts abbreviations such as `EST` because PostgreSQL does).

#### `roles`
| Column | Type | Constraints |
|---|---|---|
| `id` | `integer` | PK |
| `name` | `text` | `NOT NULL UNIQUE` |
- Not personal. Seeded: `admin`, `clinician`, `user`. Referenced by `users.role_id` (`RESTRICT`). Look up by name, never by id.

#### `users`
| Column | Type | Constraints |
|---|---|---|
| `id` | `integer` | PK |
| `email` | `text` | `NOT NULL`, length 3–254 |
| `password_hash` | `text` | `NOT NULL`, no default |
| `display_name` | `text` | `NOT NULL`, length 1–100 |
| `role_id` | `integer` | `NOT NULL`, no default, FK `roles(id)` `ON DELETE RESTRICT` |
| `timezone` | `text` | `NOT NULL DEFAULT 'America/Denver'` (`0004`, T-019; was `'UTC'`, and rows created before `0004` keep `UTC`), `users_timezone_check CHECK (is_valid_timezone(timezone))`. Written by R17 only from the app's `ZONES` list (`contracts.md` § 5) |
| `units` | `text` | `NOT NULL DEFAULT 'mgdl'`, `IN ('mgdl','mmol')` |
| `target_low`, `target_high` | `integer` | nullable; 40–300 and 40–400; both set or both NULL; `low < high`. Both NULL means use the site defaults. |
| `is_active` | `boolean` | `NOT NULL DEFAULT true` |
| `created_at`, `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()`; `updated_at` kept by trigger |
| `upload_secret_hash` (`0003`, T-018) | `text` | nullable; `users_upload_secret_hash_format CHECK (~ '^[0-9a-f]{64}$')`; the SHA-256 hex of the lowercase hex SHA-1 xDrip+ sends (ADR 0004). NULL = no upload secret |
- Indexes: unique on `lower(email)` (**consumer rule:** look accounts up with `WHERE lower(email) = lower($1)`); `users_role_id_idx (role_id)`; `users_upload_secret_hash_key`, unique on `upload_secret_hash` `WHERE upload_secret_hash IS NOT NULL` (the upload lookup).
- **PII** (`email`, `display_name`, `timezone`) and two **credentials** (`password_hash`, `upload_secret_hash`). `upload_secret_hash` never leaves `src/models/uploadSecretModel.js`.
- **`updated_at` is the upload-secret form's version** (T-018): any `UPDATE users` makes an open `/account` form stale, so its Create/Replace press gets a 409 (never data loss). Removing the `users_set_updated_at` trigger breaks that guard.
- No default role: registration must name one.

#### `glucose_readings`
| Column | Type | Constraints |
|---|---|---|
| `id` | `bigint` | PK |
| `user_id` | `integer` | `NOT NULL`, FK `users(id)` `ON DELETE CASCADE` |
| `reading_time` | `timestamptz` | `NOT NULL`: the instant the reading was taken, not the upload time |
| `mgdl` | `integer` | `NOT NULL`, 20–600 |
| `source` | `text` | `NOT NULL`, `IN ('cgm','manual')` |
| `direction`, `device` | `text` | nullable |
| `noise` | `integer` | nullable |
| `notes` | `text` | nullable, length ≤ 500 |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` (upload time) |
- Indexes: **partial unique** `glucose_readings_cgm_unique (user_id, reading_time) WHERE source = 'cgm'`; **partial unique** `glucose_readings_manual_unique (user_id, reading_time, mgdl) WHERE source = 'manual'` (`0005`, T-020: one fingerstick per user, instant and value, so a double-clicked Save stores one row); plain `glucose_readings_user_time_idx (user_id, reading_time DESC)` for range scans over every reading.
- **Consumer rule for the xDrip upload:** `INSERT … ON CONFLICT (user_id, reading_time) WHERE source = 'cgm' DO NOTHING`. The `WHERE` must match the index predicate **as the literal `source = 'cgm'`**: a bound parameter (`source = $3`) fails with "no unique or exclusion constraint matching the ON CONFLICT specification". **Consumer rule for the fingerstick form (T-020):** `INSERT … ON CONFLICT (user_id, reading_time, mgdl) WHERE source = 'manual' DO NOTHING`, with the same literal-predicate rule. Two manual readings may share an instant only with different values (a re-test); a manual and a CGM reading may share an instant. An `UPDATE` onto another fingerstick's instant and value fails with `23505` named `glucose_readings_manual_unique` (an index, not a constraint; PostgreSQL reports its name).
- **Sensitive health data.** Admins never read it (`contracts.md` § 9 I8); the schema cannot enforce that, so authorization code must. Bucket by local day in queries with `AT TIME ZONE users.timezone`; never store local times. Keyset pagination must tie-break on `id` (`(reading_time, id)`), because manual readings can share an instant. `direction` (≤ 32 chars) and `device` (≤ 100) are bounded by CHECKs; `noise` has no range. The xDrip upload validates all three at the boundary (`src/lib/xdripEntries.js`, T-018): `noise` 0–9, and an invalid value becomes NULL.

#### `event_types`
| Column | Type | Constraints |
|---|---|---|
| `id` | `integer` | PK |
| `name` | `text` | `NOT NULL`, length 1–50; unique on `lower(name)` (`event_types_name_lower_key`) |
| `unit` | `text` | `NOT NULL`, length 1–20 |
| `is_active` | `boolean` | `NOT NULL DEFAULT true` |
- Not personal. Seeded: `Carbs` g, `Insulin` u, `Exercise` min. Referenced by `events.event_type_id` (`RESTRICT`), so a type that events use cannot be deleted; deactivate it instead.

#### `events`
| Column | Type | Constraints |
|---|---|---|
| `id` | `bigint` | PK |
| `user_id` | `integer` | `NOT NULL`, FK `users(id)` `ON DELETE CASCADE` |
| `event_type_id` | `integer` | `NOT NULL`, FK `event_types(id)` `ON DELETE RESTRICT` |
| `event_time` | `timestamptz` | `NOT NULL` |
| `amount` | `numeric(7,2)` | `NOT NULL`, `> 0`; no upper bound in the schema (per-type limits belong in app code) |
| `notes` | `text` | nullable, length ≤ 500 |
| `created_at`, `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()`; `updated_at` kept by trigger |
- Indexes: `events_user_time_idx (user_id, event_time DESC)`; `events_event_type_id_idx (event_type_id)`.
- **Sensitive health data** (same rule as `glucose_readings`).

#### `site_settings`
One row, `id = 1` (`CHECK (id = 1)`).
| Column | Type | Default / constraints |
|---|---|---|
| `id` | `integer` | PK, `DEFAULT 1`, `CHECK (id = 1)` |
| `default_units` | `text` | `'mgdl'`, `IN ('mgdl','mmol')` |
| `default_target_low` | `integer` | 70, 40–300 |
| `default_target_high` | `integer` | 180, 40–400 |
| `urgent_low` | `integer` | 54, 20–300 |
| `urgent_high` | `integer` | 250, 40–600 |
| `registration_open` | `boolean` | `true` |
| `updated_at` | `timestamptz` | `now()`; kept by trigger |
- Ordered: `urgent_low < default_target_low < default_target_high < urgent_high`. Not personal.
- `CHECK (id = 1)` stops a second row, **not a delete**. Without the row, the defaults that `users.target_* IS NULL` points to are missing until the next `db:seed`. App code must treat a missing row as an error, not as empty defaults.
- A user's personal range is **not** checked against these urgent thresholds (a CHECK cannot reference another table). T-027 decision: the admin settings save does **not** check it either, so moving an urgent threshold can leave an existing personal range outside it; those ranges are left as they are (owner can ask for a check later).
- **Writer (T-027):** `updateSettings` (admin only, R57), one `UPDATE … WHERE id = 1`; last write wins, no version column. **Readers:** `isRegistrationOpen` (R6, R7), `getSettings` (R56), `getPatientSettings` (the target range only, via `COALESCE`). `urgent_*` and `default_units` are stored but nothing reads them yet. The README's manual `UPDATE … registration_open` is now a fallback.

#### `session` (connect-pg-simple)
| Column | Type | Constraints |
|---|---|---|
| `sid` | `varchar` | `NOT NULL COLLATE "default"`, PK |
| `sess` | `json` | `NOT NULL` |
| `expire` | `timestamp(6)` | `NOT NULL`; index `IDX_session_expire` |
- **Credential store:** `sid` is a bearer credential. `expire` is `timestamp without time zone`, the one exception to the `timestamptz` rule (ADR 0002 § 9, mandated by the library).
- `session` has **no foreign key to `users`**: deleting or deactivating a user does not end their sessions. Auth must check `users.is_active` on every request, or purge sessions by user. `expire` is converted by the library using the connection's time zone, so auth should pin session connections to UTC and test it.
- **Verified (T-015, § 7):** the DDL matches the installed library's `table.sql`; `createTableIfMissing` is off. The store uses its own pool pinned to UTC (`options: -c TimeZone=UTC`), tested. With `rolling: true`, every signed-in request updates the indexed `expire` column (not a HOT update); churn and bloat are left to autovacuum and pruning at this scale. Anonymous rows (a flash for a signed-out visitor) are bounded only by pruning until T-016.

#### `care_links` (`0006`, T-022)
| Column | Type | Constraints |
|---|---|---|
| `id` | `integer` | PK, identity |
| `patient_id` | `integer` | `NOT NULL`, FK `users(id)` `ON DELETE CASCADE` |
| `caregiver_id` | `integer` | `NOT NULL`, FK `users(id)` `ON DELETE CASCADE` |
| `status` | `text` | `NOT NULL`, `care_links_status_check`: `pending`, `accepted`, `declined`, `cancelled`, `revoked` |
| `created_at`, `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()`; `updated_at` kept by trigger |
| `invited_by` (`0010`, T-025) | `text` | `NOT NULL DEFAULT 'patient'`, `care_links_invited_by_check CHECK (invited_by IN ('patient', 'caregiver'))`. Who sent the invite: the patient (R32) or a clinician (R55). Rows before `0010` are all `'patient'` (the default filled them); the default stays so an insert that omits it is a patient's invite. **It decides who may answer a pending link**, so changing its values or meaning is a contract change |
- `care_links_not_self CHECK (patient_id <> caregiver_id)`.
- Indexes: **partial unique** `care_links_open_unique (patient_id, caregiver_id) WHERE status IN ('pending', 'accepted')` (one open link per pair; a declined, cancelled or revoked pair can be invited again as a new row); `care_links_patient_idx (patient_id)`; `care_links_caregiver_idx (caregiver_id, status)`.
- **Consumer rule:** the invite inserts with `ON CONFLICT (patient_id, caregiver_id) WHERE status IN ('pending', 'accepted') DO NOTHING`, the predicate written exactly as the index (the same literal-predicate rule as `glucose_readings`).
- Transitions (the only allowed ones, enforced by the app's `WHERE`, not the schema): pending → accepted / declined (the **recipient**: the caregiver when `invited_by = 'patient'`, the patient when `'caregiver'`), pending → cancelled (the **sender**), accepted → revoked (either). T-025; for `'patient'` rows this is T-022's rule.
- **Classification:** relationship metadata, PII-adjacent (who cares for whom). Consumers: `src/models/careLinkModel.js`.

#### `care_link_history` (`0006`, T-022)
| Column | Type | Constraints |
|---|---|---|
| `id` | `bigint` | PK, identity |
| `care_link_id` | `integer` | `NOT NULL`, FK `care_links(id)` `ON DELETE CASCADE` |
| `from_status` | `text` | nullable (NULL = the invite was created); `care_link_history_from_status_check` (the five statuses) |
| `to_status` | `text` | `NOT NULL`; `care_link_history_to_status_check` |
| `changed_by` | `integer` | nullable, FK `users(id)` `ON DELETE SET NULL` |
| `changed_at` | `timestamptz` | `NOT NULL DEFAULT now()` |
- Indexes: `care_link_history_link_idx (care_link_id, changed_at)`; `care_link_history_changed_by_idx (changed_by)`.
- Written only in the same statement as the status change (a CTE), so a link and its history never disagree.
- **Deleting either account removes the link and its whole history** (CASCADE through `care_links`), so a patient loses the record of a deleted caregiver; `changed_by`'s `SET NULL` is a guard that cannot be observed today (it is always one of the two people). Matches the `PROJECT_PLAN.md` § 10 draft.
- **Classification:** as `care_links`. Consumers: `src/models/careLinkModel.js`.

#### `day_comments` (`0007`, T-022)
| Column | Type | Constraints |
|---|---|---|
| `id` | `bigint` | PK, identity |
| `patient_id` | `integer` | `NOT NULL`, FK `users(id)` `ON DELETE CASCADE` |
| `author_id` | `integer` | nullable, FK `users(id)` `ON DELETE SET NULL` (the patient keeps a deleted author's comments, shown as "Deleted account") |
| `comment_date` | `date` | `NOT NULL`: a calendar date in the patient's time zone |
| `body` | `text` | `NOT NULL`, `day_comments_body_length CHECK (char_length(body) BETWEEN 1 AND 1000)` |
| `created_at`, `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()`; `updated_at` kept by trigger |
- Indexes: `day_comments_patient_date_idx (patient_id, comment_date)`; `day_comments_author_idx (author_id)`; **unique** `day_comments_once (patient_id, author_id, comment_date, md5(body))` (owner, 2026-12-08: a double-clicked Add stores one row; `md5` keeps the key under btree's size limit).
- **Consumer rule:** insert with `ON CONFLICT (patient_id, author_id, comment_date, md5(body)) DO NOTHING`. An edit onto the same text as another of the author's comments that day fails with `23505` `day_comments_once`. Comments whose author was deleted (`author_id` NULL) never clash (NULLs are distinct in a unique index); intended, since no new comment can have a NULL author.
- **Sensitive health data** (I8): admins never read it. Consumers: `src/models/dayCommentModel.js`.

#### `articles` (`0008`, T-023)
| Column | Type | Constraints |
|---|---|---|
| `id` | `integer` | PK, identity |
| `author_id` | `integer` | nullable, FK `users(id)` `ON DELETE SET NULL` (an admin's articles outlive their account; the seeded article has none) |
| `title` | `text` | `NOT NULL`, `articles_title_length CHECK (char_length(title) BETWEEN 1 AND 150)` |
| `slug` | `text` | `NOT NULL`, `articles_slug_key UNIQUE`, `articles_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 80)` |
| `body` | `text` | `NOT NULL`, the Markdown source, `articles_body_length CHECK (char_length(body) BETWEEN 1 AND 20000)` |
| `status` | `text` | `NOT NULL DEFAULT 'draft'`, `articles_status_check CHECK (status IN ('draft', 'published'))` |
| `created_at`, `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()`; `updated_at` kept by `articles_set_updated_at` |
- Index: `articles_author_id_idx (author_id)`. The lists scan and sort the whole (small) table; no index on `status` or `updated_at`, accepted at this size.
- The reserved slugs (`create`, `saved`, `recommended`) are refused in app code only (`src/middleware/validation/articles.js`), not by a CHECK.
- **Unpublish:** setting an article back to `draft` keeps its saves and likes but hides them (R46 and every published list filter on `status = 'published'`); they show again if it is published again. Intended.
- **Classification:** public site content, not personal; `author_id` is a pseudonymous link to an admin's `users` row and is never shown publicly. Consumers: `src/models/articleModel.js`.

#### `article_saves` and `article_likes` (`0008`, T-023)
| Column | Type | Constraints |
|---|---|---|
| `user_id` | `integer` | `NOT NULL`, FK `users(id)` `ON DELETE CASCADE` |
| `article_id` | `integer` | `NOT NULL`, FK `articles(id)` `ON DELETE CASCADE` |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` (the Saved list's order) |
- `PRIMARY KEY (user_id, article_id)` (`article_saves_pkey`, `article_likes_pkey`): one save and one like per user and article. Indexes `article_saves_article_id_idx`, `article_likes_article_id_idx (article_id)`.
- **Consumer rule:** insert with `INSERT … SELECT $1, id FROM articles WHERE id = $2 AND status = 'published' ON CONFLICT (user_id, article_id) DO NOTHING`; remove with `DELETE`. Both are idempotent.
- **Classification:** personal (who reads what). Shown only to that user; everyone else, admins included, sees counts only. Consumers: `src/models/articleModel.js`.

#### `article_recommendations` (`0009`, T-024)
| Column | Type | Constraints |
|---|---|---|
| `patient_id` | `integer` | `NOT NULL`, FK `users(id)` `ON DELETE CASCADE` |
| `article_id` | `integer` | `NOT NULL`, FK `articles(id)` `ON DELETE CASCADE` (owner, 2026-12-10: a deleted article's recommendations go) |
| `clinician_id` | `integer` | nullable, FK `users(id)` `ON DELETE SET NULL` (the patient keeps it, shown "Deleted account"). The **first** clinician to recommend the article; later attempts by any clinician are dropped and leave no record |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` (the list's order) |
- `PRIMARY KEY (patient_id, article_id)` (`article_recommendations_pkey`): one per patient and article, from any clinician (owner, option A). Indexes `article_recommendations_article_id_idx (article_id)`, `article_recommendations_clinician_id_idx (clinician_id)`.
- **Consumer rule:** insert with the `INSERT … SELECT` in § 3 and `ON CONFLICT (patient_id, article_id) DO NOTHING`; the patient's Remove is a `DELETE`, after which it can be recommended again.
- **Unpublish** (owner, 2026-12-10): the row is kept and hidden (the list filters `status = 'published'`), as for saves. A revoked care link or a role change keeps existing rows; only new ones need the role and an accepted link.
- **Classification:** personal (who reads what; which clinician this patient sees). The list is shown only to the patient. A linked clinician sees only, per article, whether the patient's list already holds it (not who or when); a removal re-enables the option, so it shows that too (owner-accepted). Not health data. Consumers: `src/models/articleModel.js`, `src/models/careLinkModel.js` (`listAcceptedPatients`).

#### `support_tickets` (`0011`, T-028)
| Column | Type | Constraints |
|---|---|---|
| `id` | `integer` | PK, identity |
| `user_id` | `integer` | `NOT NULL`, FK `users(id)` `ON DELETE CASCADE` (the filer) |
| `category` | `text` | `NOT NULL`, `support_tickets_category_check`: `bug`, `feature`, `help` |
| `subject` | `text` | `NOT NULL`, `support_tickets_subject_length CHECK (char_length(subject) BETWEEN 1 AND 150)` |
| `status` | `text` | `NOT NULL DEFAULT 'open'`, `support_tickets_status_check`: `open`, `in_progress`, `completed`, `wont_complete` |
| `created_at`, `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()`; `updated_at` kept by `support_tickets_set_updated_at` (moves on a status change; a reply does not touch the ticket row) |
- No assignee column (owner, 2026-12-11: "in progress" with no person attached), so the held `assigned_to` fix from § 4 does not apply.
- Indexes: **partial unique** `support_tickets_active_once (user_id, category, subject) WHERE status IN ('open', 'in_progress')` (double-submit guard: one active ticket per user, type and subject; a closed ticket frees the key); `support_tickets_user_idx (user_id, created_at DESC)` (R58); `support_tickets_status_idx (status, created_at DESC)` (R63).
- **Consumer rule:** filing inserts with `ON CONFLICT (user_id, category, subject) WHERE status IN ('open', 'in_progress') DO NOTHING`, the predicate written exactly as the index (the literal-predicate rule). No status change can hit the index: `open` → `in_progress` updates the same row, closed rows leave it, and there is no reopen. Adding a reopen would make it possible (`23505` on the update).
- Transitions (the only allowed ones, enforced by the app's `WHERE`, not the schema; any admin): `open` → `in_progress`; `in_progress` → `completed`; `open` or `in_progress` → `wont_complete`. `completed` and `wont_complete` are final.
- **Classification:** personal: free text the user chooses to send to the admins (it may hold anything they type, PII or health details included; the form says admins will read it). Shown to the filer and to admins only; not I8 health data (`contracts.md` § 9). Consumers: `src/models/ticketModel.js`.

#### `ticket_messages` (`0011`, T-028)
| Column | Type | Constraints |
|---|---|---|
| `id` | `bigint` | PK, identity |
| `ticket_id` | `integer` | `NOT NULL`, FK `support_tickets(id)` `ON DELETE CASCADE` |
| `author_id` | `integer` | nullable, FK `users(id)` `ON DELETE SET NULL` (a deleted admin's replies stay, shown "Deleted account") |
| `body` | `text` | `NOT NULL`, `ticket_messages_body_length CHECK (char_length(body) BETWEEN 1 AND 5000)` |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` |
- The ticket's description is its first message (written in the filing statement).
- Indexes: `ticket_messages_ticket_idx (ticket_id, created_at)`; `ticket_messages_author_idx (author_id)` (the held fix); **unique** `ticket_messages_once (ticket_id, author_id, md5(body))` (double-submit guard, as `day_comments_once`; `md5` keeps a 5000-character body under btree's size limit; default NULLS DISTINCT, so the `SET NULL` on an account delete never clashes).
- **Consumer rule:** replies insert with `INSERT … SELECT … FROM support_tickets WHERE id = $1 AND status IN ('open', 'in_progress') [AND user_id = $4] ON CONFLICT (ticket_id, author_id, md5(body)) DO NOTHING`; 0 rows is a duplicate or a closed ticket, told apart by re-reading the status. Sending the very same text twice on one ticket is dropped (accepted, as day comments).
- **Classification:** as `support_tickets`. Consumers: `src/models/ticketModel.js`.

#### `ticket_history` (`0011`, T-028)
| Column | Type | Constraints |
|---|---|---|
| `id` | `bigint` | PK, identity |
| `ticket_id` | `integer` | `NOT NULL`, FK `support_tickets(id)` `ON DELETE CASCADE` |
| `from_status` | `text` | nullable (NULL = the ticket was filed); `ticket_history_from_status_check` (the four statuses) |
| `to_status` | `text` | `NOT NULL`; `ticket_history_to_status_check` |
| `changed_by` | `integer` | nullable, FK `users(id)` `ON DELETE SET NULL` (the filer for the first row, then the admin) |
| `changed_at` | `timestamptz` | `NOT NULL DEFAULT now()` |
- Indexes: `ticket_history_ticket_idx (ticket_id, changed_at)`; `ticket_history_changed_by_idx (changed_by)`.
- Written only in the same statement as the filing or the status change (a CTE), so a ticket and its history never disagree. Same shape as `care_link_history`.
- **Classification:** as `support_tickets`. Consumers: `src/models/ticketModel.js`.

#### Foreign keys, deletes and seed
- `ON DELETE`: `users.role_id` RESTRICT; `events.event_type_id` RESTRICT; `events.user_id` and `glucose_readings.user_id` CASCADE (deleting an account removes its health data; backups keep it until rotated, § 5); T-022: `care_links.patient_id`, `care_links.caregiver_id`, `care_link_history.care_link_id` and `day_comments.patient_id` CASCADE; `care_link_history.changed_by` and `day_comments.author_id` SET NULL; T-023: `article_saves.user_id`, `article_saves.article_id`, `article_likes.user_id` and `article_likes.article_id` CASCADE (deleting an article or an account removes its saves and likes), `articles.author_id` SET NULL; T-024: `article_recommendations.patient_id` and `.article_id` CASCADE, `.clinician_id` SET NULL; T-028: `support_tickets.user_id`, `ticket_messages.ticket_id` and `ticket_history.ticket_id` CASCADE (deleting an account removes the tickets it filed), `ticket_messages.author_id` and `ticket_history.changed_by` SET NULL. Every foreign key column leads an index.
- **Seed** (`database/seed.sql`): roles and `site_settings` by `ON CONFLICT DO NOTHING`; `event_types` only while the table is empty. **Edge:** if an admin deletes every event type, the next `db:seed` recreates the three defaults. The planned admin UI should deactivate rather than delete; that is an assumption for the admin-content task, not a control today. T-023: one published starter article, "Connect xDrip+ to Glucoscope" (`author_id` NULL), only while `articles` is empty; if an admin deletes every article, the next `db:seed` adds it again (the same edge as `event_types`).
- `lock_timeout` is not set in the migrations: no live traffic yet. Revisit in T-006.
- `is_valid_timezone` is `STABLE`. A `pg_restore` onto a server whose time zone database has dropped a zone name would fail that CHECK (T-010 note).

## 3. Query access rules (in code today)

- **Auth queries (T-015), all parameterised:** `findSessionUser` (called by `loadUser`, T-021): `SELECT u.id, u.display_name, u.email, r.name AS role, u.is_active FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1` (never `password_hash`); login lookup: `SELECT id, password_hash, is_active FROM users WHERE lower(email) = lower($1)` (uses `users_email_lower_key`); insert: `INSERT INTO users (email, password_hash, display_name, role_id) VALUES ($1, $2, $3, (SELECT id FROM roles WHERE name = 'user')) RETURNING id` (a missing role fails with `23502`); `SELECT registration_open FROM site_settings WHERE id = 1` (a missing row is an error, so registration fails closed). Errors on `users` writes are rethrown with only the code and constraint name (I9).

- **xDrip+ queries (T-018), all parameterised, errors rethrown code-only:** lookup `SELECT id FROM users WHERE upload_secret_hash = $1 AND is_active` (uses `users_upload_secret_hash_key`); `/account` state `SELECT upload_secret_hash IS NOT NULL AS has, (extract(epoch FROM updated_at) * 1000000)::bigint AS version FROM users WHERE id = $1`; replace `UPDATE users SET upload_secret_hash = $2 WHERE id = $1 AND is_active AND (extract(epoch FROM updated_at) * 1000000)::bigint = $3 RETURNING id` (0 rows = stale); insert `INSERT INTO glucose_readings (user_id, reading_time, mgdl, source, direction, device, noise) SELECT $1::int, timestamptz 'epoch' + t * interval '1 millisecond', m, 'cgm', d, dv, n FROM unnest($2::bigint[], $3::int[], $4::text[], $5::text[], $6::int[]) AS x(t, m, d, dv, n) ON CONFLICT (user_id, reading_time) WHERE source = 'cgm' DO NOTHING`. Rows are sorted by time before the insert so overlapping uploads lock in the same order. `reading_time` keeps xDrip+'s `date` to the millisecond.

- **Dashboard queries (T-019), all parameterised.** Health-data reads take `req.patient.id` only (I8). Settings: `SELECT u.timezone, COALESCE(u.target_low, s.default_target_low) AS low, COALESCE(u.target_high, s.default_target_high) AS high FROM users u CROSS JOIN site_settings s WHERE u.id = $1 AND s.id = 1` (no row throws: fails closed; the both-or-neither CHECK means a personal value is never mixed with a default). Newest (CGM only, T-020): `SELECT reading_time, mgdl, direction FROM glucose_readings WHERE user_id = $1 AND source = 'cgm' ORDER BY reading_time DESC, id DESC LIMIT 1`. Window: `SELECT reading_time, mgdl, source, notes … WHERE user_id = $1 AND reading_time >= $2 AND reading_time <= $3 ORDER BY reading_time, id` (both sources: CGM rows are the line, manual rows the dots; `notes` feeds a dot's hover text) and the CGM-only aggregate (`AND source = 'cgm'`, T-020) `count(*)::int, round(avg(mgdl))::int, min, max, count(*) FILTER (WHERE mgdl < $4)::int, count(*) FILTER (WHERE mgdl > $5)::int` over the same window. The window is **bounded by now** (`$3`), because T-018 accepts readings up to 1 hour ahead; the line and the stats count the same CGM rows, and the dots are the window's manual rows. The source filters are literals, never bound. The reading queries use `glucose_readings_user_time_idx` (the CGM-only ones may use `glucose_readings_cgm_unique`). On an empty window `n` is 0 and `avg`/`min`/`max` are NULL (decide emptiness by `n`). The three reads run as separate statements, so an upload between them can make counts differ by one (accepted). Time zone: `UPDATE users SET timezone = $2 WHERE id = $1 AND is_active` (0 rows = deactivated mid-request); errors rethrown with code and constraint only (a `users_timezone_check` failure carries the row, I9); it moves `updated_at` (see `users`).

- **Fingerstick queries (T-020), all parameterised, `user_id = req.patient.id`, `source = 'manual'` as a literal; errors rethrown with code and constraint only (I9: a CHECK or unique failure carries the row):** list `SELECT id, reading_time, mgdl, notes FROM glucose_readings WHERE user_id = $1 AND source = 'manual' ORDER BY reading_time DESC, id DESC LIMIT $2 OFFSET $3` (26 rows from `(page − 1) × 25`; can use a backward scan of `glucose_readings_manual_unique`, with an incremental sort on `id`); one `… WHERE id = $1 AND user_id = $2 AND source = 'manual'`; insert `INSERT INTO glucose_readings (user_id, reading_time, mgdl, source, notes) VALUES ($1, $2, $3, 'manual', $4) ON CONFLICT (user_id, reading_time, mgdl) WHERE source = 'manual' DO NOTHING RETURNING id` (no row = already stored); update `UPDATE glucose_readings SET reading_time = $3, mgdl = $4, notes = $5 WHERE id = $1 AND user_id = $2 AND source = 'manual'`; delete `DELETE FROM glucose_readings WHERE id = $1 AND user_id = $2 AND source = 'manual'`. Ids are passed and returned as strings (bigint). `reading_time` is bound as a JavaScript `Date` (an instant), never a wall-clock string. The `source = 'manual'` filter is what keeps CGM rows read-only (§ 4).

- **Admin queries (T-017), all parameterised, errors rethrown with code and constraint only (I9: the search text may be an email; a write error can carry the row):** list `SELECT u.id, u.display_name, u.email, r.name AS role, u.is_active, u.created_at FROM users u JOIN roles r ON r.id = u.role_id [WHERE u.email ILIKE $3 ESCAPE '\' OR u.display_name ILIKE $3 ESCAPE '\'] ORDER BY u.created_at DESC, u.id DESC LIMIT $1 OFFSET $2` (the pattern is `%q%` with `\`, then `%` and `_`, escaped; a sequential scan and sort of `users`, accepted at this size); one account: the same columns `WHERE u.id = $1`; role `UPDATE users SET role_id = (SELECT id FROM roles WHERE name = $2) WHERE id = $1` (the name is checked against `admin`, `clinician`, `user` first); status `UPDATE users SET is_active = $2 WHERE id = $1`; revoke `UPDATE users SET upload_secret_hash = NULL WHERE id = $1` (in `uploadSecretModel.js`, ADR 0004); delete `DELETE FROM users WHERE id = $1` (readings and events by `CASCADE`; `session` rows stay until pruned, and `loadUser` signs the user out). Writes return the row count; 0 means the account is gone. Every admin `UPDATE` moves `updated_at`, so the target's open `/account` upload-secret form gets a harmless 409. Never selects `password_hash`, `upload_secret_hash` or health data.

- **Caregiver queries (T-022), all parameterised, errors rethrown with code and constraint only (I9: an invite error can carry the email):** invite `WITH l AS (INSERT INTO care_links (patient_id, caregiver_id, status, invited_by) SELECT $1::int, u.id, 'pending', 'patient' FROM users u JOIN roles r ON r.id = u.role_id WHERE lower(u.email) = lower($2) AND u.is_active AND u.id <> $1::int AND r.name <> 'clinician' ON CONFLICT (patient_id, caregiver_id) WHERE status IN ('pending', 'accepted') DO NOTHING RETURNING id) INSERT INTO care_link_history (care_link_id, from_status, to_status, changed_by) SELECT id, NULL, 'pending', $1::int FROM l` (uses `users_email_lower_key`; no row = unknown, disabled, self, already open, or (T-025) a clinician). Clinician request (T-025, R55): the same statement with `SELECT u.id, $1::int, 'pending', 'caregiver' FROM users u WHERE lower(u.email) = lower($2) AND u.is_active AND u.id <> $1::int` (`$1` = `req.user.id`, the caregiver; the role is checked by the route only). Transition `WITH u AS (UPDATE care_links SET status = '<to>' WHERE id = $1 AND status = '<from>' AND <actor rule> RETURNING id) INSERT INTO care_link_history … SELECT id, '<from>', '<to>', $2 FROM u`, with the actor rule (T-025) recipient `((invited_by = 'patient' AND caregiver_id = $2) OR (invited_by = 'caregiver' AND patient_id = $2))` (accept, decline), sender `((invited_by = 'patient' AND patient_id = $2) OR (invited_by = 'caregiver' AND caregiver_id = $2))` (cancel) or `(patient_id = $2 OR caregiver_id = $2)` (revoke); statuses and rules are literals from a fixed table in code. Under READ COMMITTED two concurrent transitions serialise on the row lock and the loser re-checks `status` and changes 0 rows. Access check (`requirePatientAccess`, other ids only): `SELECT p.display_name FROM care_links l JOIN users p ON p.id = l.patient_id WHERE l.patient_id = $1 AND l.caregiver_id = $2 AND l.status = 'accepted' AND p.is_active` (can use `care_links_open_unique`). Pending count (T-025: invites to answer) `… WHERE status = 'pending' AND ((invited_by = 'patient' AND caregiver_id = $1) OR (invited_by = 'caregiver' AND patient_id = $1))` (`care_links_caregiver_idx`, `care_links_patient_idx`). Lists and history join `users` for names and emails; never `password_hash` or `upload_secret_hash`; unpaginated (small).

- **Day-comment queries (T-022), all parameterised, `patient_id = req.patient.id`, errors rethrown with code and constraint only (I9: the body is health data):** list `SELECT d.id, d.author_id, u.display_name AS author_name, d.body, d.created_at, d.updated_at > d.created_at AS edited FROM day_comments d LEFT JOIN users u ON u.id = d.author_id WHERE d.patient_id = $1 AND d.comment_date = $2::date ORDER BY d.created_at, d.id`; add `INSERT … ON CONFLICT (patient_id, author_id, comment_date, md5(body)) DO NOTHING RETURNING id`; own comment `… WHERE id = $1 AND patient_id = $2 AND author_id = $3`; edit `UPDATE day_comments SET body = $4 WHERE id = $1 AND patient_id = $2 AND author_id = $3 RETURNING to_char(comment_date, 'YYYY-MM-DD')`; delete `DELETE … WHERE id = $1 AND patient_id = $2 AND (author_id = $3 OR patient_id = $3) RETURNING to_char(comment_date, 'YYYY-MM-DD')`. Dates are passed and returned as `'YYYY-MM-DD'` strings, never a JavaScript `Date` (a `date` has no zone).

- **Article queries (T-023), all parameterised, errors rethrown with code and constraint only:** list `SELECT a.id, a.title, a.slug, a.status, a.updated_at, (SELECT count(*)::int FROM article_likes l WHERE l.article_id = a.id) AS like_count, (SELECT count(*)::int FROM article_saves s WHERE s.article_id = a.id) AS save_count FROM articles a WHERE a.status = 'published' OR $1 ORDER BY a.updated_at DESC, a.id DESC` (`$1` true only for an admin; counts are correlated subqueries on the `article_id` indexes, never a double join that would multiply rows); one by slug with the like count and `EXISTS` for this user's save and like (`$2` NULL when signed out → false), on `articles_slug_key`; one by id; the published slug by id; insert and update return the slug (`23505` `articles_slug_key` → a 422); delete by id; save/like and unsave/unlike per the consumer rule above, the table name picked from a fixed in-code object (`save` → `article_saves`, `like` → `article_likes`), never from request data; saved list `SELECT a.id, a.title, a.slug, a.updated_at FROM article_saves s JOIN articles a ON a.id = s.article_id WHERE s.user_id = $1 AND a.status = 'published' ORDER BY s.created_at DESC, a.id DESC` (the primary key's leading `user_id`).

- **Recommendation queries (T-024), all parameterised, errors rethrown with code and constraint only:** recommend `INSERT INTO article_recommendations (patient_id, article_id, clinician_id) SELECT l.patient_id, a.id, l.caregiver_id FROM care_links l JOIN users p ON p.id = l.patient_id JOIN articles a ON a.id = $3 WHERE l.patient_id = $1 AND l.caregiver_id = $2 AND l.status = 'accepted' AND p.is_active AND a.status = 'published' ON CONFLICT (patient_id, article_id) DO NOTHING` (`$2` is always `req.user.id`; the rules are in the `WHERE`, so there is no check-then-act gap; `care_links_open_unique` allows one accepted link per pair, so at most one row); remove `DELETE … WHERE patient_id = $1 AND article_id = $2` (`$1` = `req.user.id`); list `SELECT a.id, a.title, a.slug, r.created_at, c.display_name AS clinician_name FROM article_recommendations r JOIN articles a ON a.id = r.article_id LEFT JOIN users c ON c.id = r.clinician_id WHERE r.patient_id = $1 AND a.status = 'published' ORDER BY r.created_at DESC, a.id DESC`; picker `SELECT p.id, p.display_name, p.email, EXISTS (SELECT 1 FROM article_recommendations r WHERE r.patient_id = p.id AND r.article_id = $2) AS recommended FROM care_links l JOIN users p ON p.id = l.patient_id WHERE l.caregiver_id = $1 AND l.status = 'accepted' AND p.is_active ORDER BY p.display_name, p.id` (`care_links_caregiver_idx`; the `EXISTS` is a primary-key lookup).

- **Support-ticket queries (T-028), all parameterised, errors rethrown with code and constraint only (I9: a subject or body can carry anything the user typed):** file `WITH t AS (INSERT INTO support_tickets (user_id, category, subject) VALUES ($1, $2, $3) ON CONFLICT (user_id, category, subject) WHERE status IN ('open', 'in_progress') DO NOTHING RETURNING id), m AS (INSERT INTO ticket_messages (ticket_id, author_id, body) SELECT id, $1, $4 FROM t RETURNING ticket_id) INSERT INTO ticket_history (ticket_id, from_status, to_status, changed_by) SELECT ticket_id, NULL, 'open', $1 FROM m RETURNING ticket_id` (a conflict stores nothing; then a new statement looks up the active ticket `WHERE user_id = $1 AND category = $2 AND subject = $3 AND status IN ('open', 'in_progress')`, which sees a concurrent winner once it commits); own list `… WHERE user_id = $1 ORDER BY created_at DESC, id DESC` (`support_tickets_user_idx`); admin list `… JOIN users u ON u.id = t.user_id WHERE ($1::text IS NULL OR t.status = $1) ORDER BY t.created_at DESC, t.id DESC LIMIT $2 OFFSET $3` (`$1` checked against the four statuses first); one ticket `… WHERE t.id = $1 AND ($2::int IS NULL OR t.user_id = $2)` (the filer's own, or any for admins), its messages `LEFT JOIN users`/`roles` for the author's name and role `ORDER BY created_at, id`, and its history `ORDER BY changed_at, id`; reply per the consumer rule above; transition `WITH o AS (SELECT id, status FROM support_tickets WHERE id = $1 AND status IN (<from>) FOR UPDATE), u AS (UPDATE support_tickets s SET status = '<to>' FROM o WHERE s.id = o.id RETURNING s.id, o.status AS from_status) INSERT INTO ticket_history (ticket_id, from_status, to_status, changed_by) SELECT id, from_status, '<to>', $2 FROM u` (statuses are literals from a fixed table in code; `RETURNING` gives new values only, so the old status comes from the locked `o`; under READ COMMITTED a concurrent change makes the loser re-check `status` and change 0 rows). Never selects `password_hash` or `upload_secret_hash`; the filer's email is shown to admins only (R64).

- All SQL goes through `query(text, params?)` in `src/models/db.js`, which passes it to `pool.query`.
- **Values must be passed as `$1`-style parameters, never concatenated into SQL text** (`db.js:23`; `contracts.md` § 9 I4). The runner and seeder follow the same rule (`schema_migrations` inserts use `$1`–`$3`); migration and seed files are SQL text run as written.
- `query` lets errors propagate, so they reach the global error handler and render a 500 page. Model functions may catch errors and return consistent empty results where that is the right behaviour; this pattern is allowed by the course rubric and recorded in `PROJECT_PLAN.md` § 9.
- `checkConnection()` is the one function that swallows errors: it returns `false` and logs only a label and the error code. The global error handler still logs full errors and is T-011 scope.
- The operator CLIs (`database/*.js`) do not use `query`; each checks out one client through `withClient` so its lock, transaction and guards all run on the same session (`contracts.md` § 5).

## 4. Data rules (owner decisions; the schema enforces the first four, the rest are for app code)

From `PROJECT_PLAN.md` § 9 ("decided"):
- Glucose is stored as **integer mg/dL**. Units are converted only for display.
- Times are stored as **`TIMESTAMPTZ`** and rendered in the user's time zone.
- Indexes on `(user_id, reading_time)` exist (§ 2). Expected volume is about 288 CGM readings per user per day.
- Duplicate xDrip+ uploads are dropped by the partial unique index plus `ON CONFLICT (user_id, reading_time) WHERE source = 'cgm' DO NOTHING` (§ 2; `PROJECT_PLAN.md` § 7).
- Manual readings use `source = 'manual'` and can be edited. CGM data is read-only (§ 6).
- Deleting an account removes its health data through `CASCADE` (§ 2; `PROJECT_PLAN.md` § 3).

The **draft table list** with planned `CASCADE` / `SET NULL` choices is in [`PROJECT_PLAN.md` § 10](../PROJECT_PLAN.md), which the owner marks **proposed**. It is not a contract. **Deferred tables:** none left. `support_tickets` and `ticket_messages` were built in T-028 (§ 2) with the held `ticket_messages.author_id` index, plus `ticket_history`; the held `support_tickets.assigned_to` index was dropped with the column (owner, 2026-12-11: no assignee). (`care_links`, `care_link_history` and `day_comments` were built in T-022 with their held fixes: the `changed_by` and `author_id` indexes, the open-link partial unique index, and the status CHECKs; § 2.) `articles` was built in T-023 (§ 2) **without** the draft's `category` column (owner decision, 2026-12-09: no categories), plus `article_saves` and `article_likes`. When a table is created, it moves into § 2 of this file, along with its columns, types, indexes, foreign keys, PII classification and consumers.

## 5. PII and health-data classification

- **Accounts exist since T-015** (`users` rows hold PII and a credential). `session.sess` is classed as a credential and holds only `cookie`, `userId` (a pseudonymous key to PII) and `flash` (fixed non-personal copy). The columns below are classified: Classes: `users.email`, `display_name`, `timezone` = PII; `users.password_hash`, `users.upload_secret_hash` and `session.sid`/`sess` = credentials; `glucose_readings`, `events` and `day_comments.body` (T-022) = sensitive health data; `care_links` and `care_link_history` = relationship metadata (PII-adjacent); `article_saves`, `article_likes` (T-023) = personal (who reads what; counts only to others); `article_recommendations` (T-024) = personal (the list only to the patient; see § 2); `support_tickets`, `ticket_messages`, `ticket_history` (T-028) = personal (user-written text sent to the admins by the user's choice; shown to the filer and admins only); `roles`, `event_types`, `site_settings`, `articles` (T-023) = not personal. Test rows must be synthetic: PostgreSQL error text repeats values (§ 5, I9).
- Glucose readings, manual events and day comments (`day_comments.body`, T-022) are **health data**, classified **sensitive** (see `architecture.md` § 2, owned by the Architect). Rule (I8, built): admins never read them (`PROJECT_PLAN.md` § 3).
- Account data (email, display name, password hash) is PII or credentials; `users.upload_secret_hash` (T-018) is a credential. The plain upload secret is never stored.
- **Backup files** (ADR 0002 § 6, planned and built in T-010) hold every table, so they hold all PII, credentials and health data. They are classified **sensitive** and stored as follows:
  - **Location:** `BACKUP_DIR`, outside the repo and not under `/tmp`. The directory has mode 700.
  - **Files:** mode 600, never logged.
  - **Retention:** the newest 5 are kept.
  - **Privacy note:** a deleted account's data stays in backups until the newest 5 have rotated past it.
- **Database errors must not reach the logs with values in them** (`contracts.md` § 9 I9). Built for every database path except the global `errorHandler`, which is T-011; T-011 also makes I9 binding.

## 6. How to change the schema safely

**Decided in [ADR 0002](./decisions/0002-database-migrations.md) (T-005, 2026-11-20).** The T-009 runner and test database are built; backups are T-010, roles are T-011, and schema v1 is T-013.

### Rules
1. **One migration per change:** `database/migrations/NNNN_short_snake_name.sql`.
   - The number has four digits, is sequential, and is never reused.
   - Apply it with `npm run db:migrate`, never on app startup.
   - An applied file is **never edited**, because the runner checks its SHA-256 against `schema_migrations`.
2. **Forward-only.**
   - Fix a mistake with a new migration.
   - Changes follow expand-then-contract, so the previous release still runs on the new schema.
   - The default rollback is the app, not the database.
3. **The Data Engineer redlines apply to every migration:**
   - no destructive change without a deprecation plan and a forward fix,
   - no `NOT NULL` on a populated column without a tested backfill,
   - no foreign-key column without an index.
4. **Markers.**
   - A destructive file starts with `-- migrate:destructive`, and running it needs `--confirm-destructive`.
   - A file that cannot run inside a transaction (for example `CREATE INDEX CONCURRENTLY`) starts with `-- migrate:no-transaction` and holds **one statement**. PostgreSQL itself rejects a multi-statement file containing `CONCURRENTLY`; for any other statement the one-statement rule is **checked in Data Engineer review**, not parsed at runtime. Use `IF NOT EXISTS` where possible.
   - Markers are the lines at the top of the file, exactly `-- migrate:destructive` or `-- migrate:no-transaction`. Any other line that looks like a marker (unknown word, `--migrate:`, `-- Migrate:`, a byte-order mark first, or a marker further down) is refused, so a typo cannot silently drop a destructive marker.
   - Either marker makes the change Risky tier with Data Engineer sign-off.
   - `db:reset` treats `--yes` as the confirmation for destructive files. It runs ordinary migrations and seeds in the same transaction as the schema replacement, so a failed reset leaves the database as it was, unless a file ran its own `COMMIT` (rule 5), which commits the drop too; reset reports that the database may be part-built. If a pending migration uses `-- migrate:no-transaction`, reset commits the schema replacement first, and a failure after that point leaves the database part-built (owner-approved, 2026-12-02).
5. **Transaction control.** A default migration file **contains no transaction-control statements** (`BEGIN`, `COMMIT`, `END`, `ROLLBACK`, `COMMIT AND CHAIN`, ...). The runner checks after each file that its own transaction is still open with the same transaction ID, and refuses and records nothing if not; statements before the file's own `COMMIT` may already be committed, so the fix is by hand or with a new migration, never a plain rerun. This is a runtime check, not a parser, so PL/pgSQL `BEGIN ... END` bodies are fine. Reviewers (Data Engineer) keep transaction control out of migration and seed files. A `-- migrate:no-transaction` file that leaves a transaction open is rolled back and refused.
6. **Invalid indexes.** A failed `CREATE INDEX CONCURRENTLY` leaves an index with `indisvalid = false`. The runner checks `public` for one at the start of every run and after each no-transaction file, and refuses (recording nothing) until it is gone. Recovery: `DROP INDEX CONCURRENTLY public.<name>;` (the refusal prints the exact command), fix the file, rerun `npm run db:migrate`.
7. **Backfills.**
   - A backfill runs inside the migration's transaction, except on `glucose_readings` and `events`. On those two tables it runs as batched updates outside the transaction, with a progress check and Data Engineer review.
   - Migrations never depend on rows from `seed.sql`.
8. **Seed data.**
   - **`database/seed.sql`** holds the default data. It runs everywhere through `npm run db:seed` and is safe to rerun.
   - **`database/seed-test.sql`** holds test accounts and sample data. It runs only in development and test, through `db:seed -- --test` or `db:reset -- --yes` (which loads both seed files).
   - Code looks reference rows up **by name, never by ID**.
9. **Deploy order:** `db:migrate` (which takes a backup first, from T-010), then `db:seed`, then restart the app.
10. **Recovery.**
   - `npm run db:restore -- --file <name> --yes` restores the backup taken before the migration (T-010).
   - Data written after that backup is lost. The owner accepted this on 2026-11-20 (`tasks/T-005.md`).
11. **Every new table or column** is added to § 2 of this file in the same pull request, with its PII classification and consumers.
12. **SQL uses parameters only** (§ 3).

### Remaining work

| Piece | Task | Blocks |
|---|---|---|
| Schema v1 tables and real seed rows | T-013 (**built**, 7 tables; five deferred, § 4) | application routes |
| Backup before migrating, `db:restore` | T-010 | T-006 (any production deploy) |
| Owner/app role split, logging invariant I9 | T-011 | T-006, and any upload of another person's data or to production (owner exception for the owner's own data on dev, `PROJECT_PLAN.md` § 15) |

### Planned exception
`connect-pg-simple`'s `session` table uses `timestamp(6)` without a time zone. This exception is required by the library and is recorded in § 2 under `session` (ADR 0002 § 9).

## 7. Verification

**T-015 (2026-12-02):** the `session` DDL was compared with the installed `connect-pg-simple` 10.0.0 `table.sql` through the catalogs (columns, types, nullability, `session_pkey`, `IDX_session_expire`) in a scratch schema: **identical** (`sid` `varchar` NOT NULL, `sess` `json` NOT NULL, `expire` `timestamp(6)` NOT NULL; primary key `session_pkey`; index `IDX_session_expire`). The only difference is the library's `WITH (OIDS=FALSE)` clause, which PostgreSQL 17 rejects, so `0002` correctly omits it. No new migration is needed. Not kept as a permanent test (owner's cut); `test-db/schema.test.js` guards our table.

**T-013 (2026-12-02):** § 2 was written from `database/migrations/0001_initial_schema.sql`, `0002_session_table.sql` and `database/seed.sql`, and checked by `test-db/schema.test.js` (exact table list, constraint and `ON DELETE` rules read from the catalogs, FK indexes, `timestamptz`, no secret-named columns) and `test-db/seed-real.test.js` (exact seed rows, idempotence, the delete-all edge). (Superseded for `session`: see the T-015 paragraph above.) `npm run test:db` passed against the `glucoscope_test` database on `postgres:17.11`.

Checked against the current repository on 2026-12-02 (T-009):
- *(Historical, T-009; superseded by the T-013 paragraph above.)* `database/` contains the migration runner, seed/reset CLIs, init scripts and `migrations/.gitkeep`; no application migration has landed yet. `seed.sql` and `seed-test.sql` are header comments only (owner call 1; rows are T-013).
- `schema_migrations` DDL was reconciled with `database/lib/migrator.js` and asserted against `pg_constraint` by `test-db/migrate.test.js`.
- Pool settings were reconciled with `src/models/db.js`; PostgreSQL 17.11 is pinned in compose and CI.
- `npm run test:db` passed against a fresh `postgres:17.11` built from `database/docker-init/`.

The Data Engineer re-checked these claims against the repo (`tasks/T-001.5.md`).

**T-005 (2026-11-20):** § 1, § 5 and § 6 were rewritten from ADR 0002.
- T-009 added the runtime `schema_migrations` contract and the review-enforced no-transaction single-statement rule.
- The PostgreSQL version was read with `postgres --version` inside the owner's dev container.
- The `glucose_readings` growth figure (288 readings a day per user, about 105k a year) comes from `PROJECT_PLAN.md` § 9.

---

**Update this doc when** any of these change: `src/models/**`; any file containing SQL; any migration, schema or seed file (`database/**`); the pool configuration or `DATABASE_URL`/`MIGRATION_DATABASE_URL` handling; the addition of `connect-pg-simple` or any other library that creates tables; ADR 0002 or its build tasks (T-009, T-010, T-011); or the backup and role setup on the server (T-006).
