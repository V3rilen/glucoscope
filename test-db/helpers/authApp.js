// Starts the real app against glucoscope_test for request-level auth tests.
// DATABASE_URL and SESSION_SECRET are set BEFORE src/app.js is imported, so
// neither the app pool nor the session-store pool can reach the dev database.
import path from "node:path";
import bcrypt from "bcryptjs";
import { connectTestDatabase, freshSchema, guardedTestUrl } from "./testDb.js";
import { applyMigrations } from "../../database/lib/migrator.js";
import { runSeed } from "../../database/lib/seeder.js";
import { startServer } from "../../test/helpers/server.js";

const DB = path.resolve(import.meta.dirname, "../../database");
export const TEST_SECRET = "test-only-session-secret-0123456789abcdef";
export const PASSWORD = "Test-Pass#42";

export async function startAuthApp({ nodeEnv = "test" } = {}) {
  const testUrl = await guardedTestUrl();
  const client = await connectTestDatabase(); // the guards run before the app can see the URL
  await freshSchema(client);
  await applyMigrations(client, path.join(DB, "migrations"));
  await runSeed(client, { migrationDir: path.join(DB, "migrations"), seedPath: path.join(DB, "seed.sql"), testSeedPath: path.join(DB, "seed-test.sql") });

  // Only now may the app see the URL (the guards above refuse DATABASE_URL == TEST_DATABASE_URL).
  process.env.DATABASE_URL = testUrl;
  process.env.SESSION_SECRET = TEST_SECRET;
  process.env.NODE_ENV = nodeEnv;
  const { default: app } = await import("../../src/app.js");
  const { closeSessionStore, storePool } = await import("../../src/models/sessionStore.js");
  const dbModule = await import("../../src/models/db.js");
  const server = await startServer(app);
  const hash = await bcrypt.hash(PASSWORD, 12);
  let counter = 0;

  // A tiny cookie jar: keeps the latest glucoscope.sid.
  const newBrowser = () => {
    const jar = { cookie: null };
    const send = async (method, p, { form, headers = {} } = {}) => {
      const h = { ...headers };
      if (jar.cookie) h.cookie = jar.cookie;
      let body;
      if (form) {
        body = new URLSearchParams(form).toString();
        h["content-type"] = "application/x-www-form-urlencoded";
      }
      const res = await server.request(method, p, { headers: h, body });
      const set = [].concat(res.headers["set-cookie"] ?? []);
      const sid = set.find((c) => c.startsWith("glucoscope.sid="));
      if (sid) jar.cookie = sid.split(";")[0];
      res.setCookies = set;
      return res;
    };
    return { jar, get: (p, o) => send("GET", p, o), post: (p, form, o) => send("POST", p, { form, ...o }), send };
  };
  const sidOf = (cookie) => decodeURIComponent(cookie.split("=")[1]).slice(2).split(".")[0];

  return {
    app, client, server, newBrowser, sidOf, closeSessionStore, storePool, appPool: dbModule,
    nextEmail: () => `user${++counter}@example.test`,
    async makeUser({ role = "user", active = true, name = "Test User" } = {}) {
      const email = `user${++counter}@example.test`;
      const { rows } = await client.query(
        "INSERT INTO users (email, password_hash, display_name, role_id, is_active) VALUES ($1, $2, $3, (SELECT id FROM roles WHERE name = $4), $5) RETURNING id",
        [email, hash, name, role, active],
      );
      return { id: rows[0].id, email };
    },
    async close() {
      await server.close();
      await closeSessionStore();
      await client.end();
    },
  };
}
