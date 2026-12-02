import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDatabase } from "./helpers/testDb.js";

let client;
before(async () => { client = await connectTestDatabase(); });
after(async () => { await client?.end(); });

test("the test suite connects as a non-superuser app role with the required privileges", async () => {
  const result = await client.query(`
    SELECT current_user AS user_name, r.rolsuper, r.rolcreatedb, r.rolcreaterole,
           has_schema_privilege(current_user, 'public', 'CREATE') AS public_create,
           has_database_privilege(current_user, current_database(), 'CREATE') AS database_create,
           has_database_privilege(current_user, 'glucoscope', 'CREATE') AS app_database_create
    FROM pg_roles r WHERE r.rolname = current_user
  `);
  const row = result.rows[0];
  assert.equal(row.user_name, "glucoscope_app");
  assert.equal(row.rolsuper, false);
  assert.equal(row.rolcreatedb, false);
  assert.equal(row.rolcreaterole, false);
  assert.equal(row.public_create, true);
  assert.equal(row.database_create, true);
  assert.equal(row.app_database_create, true);
});

test("the app role owns both databases (set by the init scripts; no test changes this)", async () => {
  const result = await client.query("SELECT datname, pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname IN ('glucoscope', 'glucoscope_test') ORDER BY datname");
  assert.deepEqual(result.rows.map((r) => `${r.datname}:${r.owner}`), ["glucoscope:glucoscope_app", "glucoscope_test:glucoscope_app"]);
});

test("public ownership in the test database is safe for the app role", async () => {
  const result = await client.query(`
    SELECT pg_get_userbyid(n.nspowner) AS owner
    FROM pg_namespace n WHERE n.nspname = 'public'
  `);
  assert.equal(result.rows[0].owner, "glucoscope_app");
  const database = await client.query("SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = current_database()");
  assert.equal(database.rows[0].owner, "glucoscope_app");
});
