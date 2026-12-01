# Glucoscope

A self-hosted, server-rendered web app for viewing and sharing blood glucose data. CGM readings arrive from xDrip+ through a Nightscout-compatible `/api/v1/entries` endpoint. Built with Node.js, Express, LiquidJS, and PostgreSQL using MVC architecture.

CSE 340 Web Backend Development final project.

> Work in progress. See [PROJECT_PLAN.md](PROJECT_PLAN.md) for the design and roadmap.

## Getting started

Requires Node.js 22.9 or newer and Docker with Compose. PostgreSQL 17 runs in the container.

1. Install dependencies: `npm install`
2. Copy `.env.example` to `.env`; set strong `POSTGRES_PASSWORD` and `APP_DB_PASSWORD` values, and use the app password in `DATABASE_URL`
3. Start PostgreSQL: `npm run db:up`
4. Apply the schema and default data: `npm run db:migrate`, then `npm run db:seed`
5. Start the development server: `npm run dev`
6. Open http://localhost:3000

The passwords are applied when the volume is first created. Changing `.env` later does not change PostgreSQL; update the role with `docker compose exec db psql -U postgres -c "ALTER ROLE glucoscope_app PASSWORD 'new-password'"`, then update `.env`.

For an existing volume, create the test database once, then rebuild development data (this deletes it):

1. `docker compose exec db psql -U postgres -c "CREATE DATABASE glucoscope_test OWNER glucoscope_app"`
2. `NODE_ENV=development npm run db:reset -- --yes`
3. `NODE_ENV=development npm run db:seed -- --test` if test fixtures are wanted

Run the guarded PostgreSQL integration suite with `npm run test:db`. It never runs against the app database.

`GET /health` returns `200` when the app can reach the database and `503` when it cannot.

If the database is down at startup, the app retries 10 times and then exits 1; `/health` returns 503 only after the app is running. In production, set `NODE_ENV=production` and run `npm start`.
