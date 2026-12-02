# Data Model — Glucoscope

> **Status: descriptive.** There are no application tables yet. The migration runner (T-009) creates `schema_migrations` at runtime; schema v1 and real seed rows are T-013.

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

Application tables are T-013.

Session storage (`connect-pg-simple`'s `session` table) is planned but not installed.

## 3. Query access rules (in code today)

- All SQL goes through `query(text, params?)` in `src/models/db.js`, which passes it to `pool.query`.
- **Values must be passed as `$1`-style parameters, never concatenated into SQL text** (`db.js:23`; `contracts.md` § 9 I4). The runner and seeder follow the same rule (`schema_migrations` inserts use `$1`–`$3`); migration and seed files are SQL text run as written.
- `query` lets errors propagate, so they reach the global error handler and render a 500 page. Model functions may catch errors and return consistent empty results where that is the right behaviour; this pattern is allowed by the course rubric and recorded in `PROJECT_PLAN.md` § 9.
- `checkConnection()` is the one function that swallows errors: it returns `false` and logs only a label and the error code. The global error handler still logs full errors and is T-011 scope.
- The operator CLIs (`database/*.js`) do not use `query`; each checks out one client through `withClient` so its lock, transaction and guards all run on the same session (`contracts.md` § 5).

## 4. Planned data rules (owner decisions, not yet in code)

From `PROJECT_PLAN.md` § 9 ("decided"):
- Glucose is stored as **integer mg/dL**. Units are converted only for display.
- Times are stored as **`TIMESTAMPTZ`** and rendered in the user's time zone.
- Index on `(user_id, reading_time)`. Expected volume is about 288 CGM readings per user per day.
- Duplicate xDrip+ uploads are dropped with a unique `(user_id, reading_time)` constraint for CGM readings plus `ON CONFLICT DO NOTHING` (§ 7).
- Manual readings use `source = 'manual'` and can be edited. CGM data is read-only (§ 6).
- Deleting an account removes its health data through `CASCADE` (§ 3).

The **draft table list** with planned `CASCADE` / `SET NULL` choices is in [`PROJECT_PLAN.md` § 10](../PROJECT_PLAN.md), which the owner marks **proposed**. It is not a contract. When a table is created, it moves into § 2 of this file, along with its columns, types, indexes, foreign keys, PII classification and consumers.

## 5. PII and health-data classification

- **No columns exist, so no PII is stored yet.**
- Planned glucose readings, manual entries and day comments are **health data**, classified **sensitive** (see `architecture.md` § 2, owned by the Architect). Planned rule: admins never read them (`PROJECT_PLAN.md` § 3).
- Planned account data (email, password hash, upload-secret hash) is PII or credentials.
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
| Schema v1 tables and real seed rows | T-013 | application routes |
| Backup before migrating, `db:restore` | T-010 | T-006 (any production deploy) |
| Owner/app role split, logging invariant I9 | T-011 | T-006, and any upload of real glucose data |

### Planned exception
`connect-pg-simple`'s `session` table uses `timestamp(6)` without a time zone. This exception is required by the library, and it will be recorded in § 2 when the table lands (ADR 0002 § 9).

## 7. Verification

Checked against the current repository on 2026-12-02 (T-009):
- `database/` contains the migration runner, seed/reset CLIs, init scripts and `migrations/.gitkeep`; no application migration has landed yet. `seed.sql` and `seed-test.sql` are header comments only (owner call 1; rows are T-013).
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
