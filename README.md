# Glucoscope

A self-hosted, server-rendered web app for viewing and sharing blood glucose data. It is for people with diabetes and for the caregivers and clinicians they choose to share with.

CGM readings arrive from xDrip+ through a Nightscout-compatible `/api/v1/entries` endpoint. Each person sees a dashboard with their current reading, a chart and basic stats, and can add fingerstick readings by hand. Patients invite caregivers (read-only, with day comments), accept care-link requests from clinicians, and can end access at any time. The site also has a Help Center of articles and a support-ticket system. Built with Node.js, Express, LiquidJS, and PostgreSQL using MVC architecture.

CSE 340 Web Backend Development final project. See [PROJECT_PLAN.md](PROJECT_PLAN.md) for the design and roadmap.

## User roles

- **admin**: manages users (roles, disabling accounts, upload secrets), articles, site settings and support tickets. An admin cannot see anyone's glucose data.
- **clinician**: sees only the patients who have accepted a care link. Can recommend articles to those patients and has the same comment ability as a caregiver.
- **user**: sees their own data, invites caregivers, and files support tickets.

## Getting started

Requires Node.js 22.9 or newer and Docker with Compose. PostgreSQL 17 runs in the container.

1. Install dependencies: `npm install`
2. Copy `.env.example` to `.env`; set strong `POSTGRES_PASSWORD` and `APP_DB_PASSWORD` values, and use the app password in both `DATABASE_URL` and `TEST_DATABASE_URL`
3. Start PostgreSQL: `npm run db:up`
4. Apply the schema and default data: `npm run db:migrate`, then `npm run db:seed`
5. Set `SESSION_SECRET` in `.env` to a random string of at least 32 characters (`node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`); the app refuses to start without it
6. Start the development server: `npm run dev`
7. Open http://localhost:3000

The passwords are applied when the volume is first created. Changing `.env` later does not change PostgreSQL; update the role with `docker compose exec db psql -U postgres -c "ALTER ROLE glucoscope_app PASSWORD 'new-password'"`, then update `.env`.

A new volume gets the role and both databases from `database/docker-init/` automatically. A volume created before the migration runner (T-009) needs the test database added once:

1. `docker compose exec db psql -U postgres -c "CREATE DATABASE glucoscope_test OWNER glucoscope_app"`
2. `docker compose exec db psql -U postgres -d glucoscope_test -c "ALTER SCHEMA public OWNER TO glucoscope_app"`

If that volume was filled by the old `db:setup` script, it has tables but no migration history, so `npm run db:migrate` refuses it. Rebuild it once with `NODE_ENV=development npm run db:reset -- --yes`. This **deletes all development data**, then applies every migration and loads both `seed.sql` and `seed-test.sql`.

Run the guarded PostgreSQL integration suite with `npm run test:db`. It needs `TEST_DATABASE_URL` in `.env` (see `.env.example`), refuses to run unless that names `glucoscope_test`, and never touches the app database. A migration file marked `-- migrate:destructive` needs `npm run db:migrate -- --confirm-destructive`.

`GET /health` returns `200` when the app can reach the database and `503` when it cannot.

If the database is down at startup, the app retries 10 times and then exits 1; `/health` returns 503 only after the app is running. In production, set `NODE_ENV=production` and run `npm start`.

## Database schema

![Entity relationship diagram of the Glucoscope database](database/erd.svg)

Generated from the migrated database with [SchemaSpy](https://schemaspy.org/) (the `schema_migrations` bookkeeping table is left out). To regenerate it, run `npm run db:up && npm run db:migrate`, then run the `schemaspy/schemaspy` Docker image against the `glucoscope` database with `-vizjs -noimplied -I "schema_migrations"` and copy `diagrams/summary/relationships.real.large.svg` to `database/erd.svg`. Column details are in [`docs/data-model.md`](docs/data-model.md).

## Accounts

Create an account at `/register`. There is no admin sign-up: make the first admin by promoting an existing account (the role takes effect on the next page load):

```
docker compose exec -T db psql -U glucoscope_app -d glucoscope -v ON_ERROR_STOP=1 -v email='you@example.com' <<'SQL'
UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'admin')
WHERE lower(email) = lower(:'email') RETURNING id, email;
SQL
```

Expect `UPDATE 1`; `UPDATE 0` means no account has that email. Use `'clinician'` or `'user'` instead of `'admin'` for the other roles. Close or reopen registration:

```
docker compose exec db psql -U glucoscope_app -d glucoscope -c "UPDATE site_settings SET registration_open = false WHERE id = 1"
```

(use `true` to reopen).

### Test accounts

One account for each role. The password is not listed here.

| Role | Email |
|---|---|
| `admin` | `admin@example.com` |
| `clinician` | `clinician@example.com` |
| `user` | `user@example.com` |

### Known limitations

- No password reset: contact the site admin.
- Registration reveals whether an email already has an account.
- A deactivated account sees the normal sign-in error: contact the site admin.
- Sign-in and registration are not rate-limited (T-016, optional future work).
- No carbs, insulin or exercise entry: the `events` and `event_types` tables exist but nothing uses them.
- CSRF protection relies on `SameSite` cookies only ([ADR 0003](docs/decisions/0003-csrf-samesite-only.md)).
