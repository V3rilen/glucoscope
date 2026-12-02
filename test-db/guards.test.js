// Guards for db:seed --test, db:reset and the test:db suite. Each negative test
// changes exactly one condition from a valid baseline and asserts the reason that
// belongs to that guard, so removing any single guard makes its test fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertDatabaseAllowlist, assertSeedEnvironment, assertTestDatabase } from "../database/lib/guards.js";
import { freshSchema } from "./helpers/testDb.js";

const PASSWORD = "guard-password-sentinel";
const VALID = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://app@localhost/glucoscope",
  TEST_DATABASE_URL: `postgres://app:${PASSWORD}@localhost/glucoscope_test`,
};
const stub = (name) => ({ query: async () => ({ rows: [{ name }] }) });
const testDb = stub("glucoscope_test");

function rejectsWith(promise, reason) {
  return assert.rejects(promise, (err) => {
    assert.match(err.message, reason);
    assert.match(err.message, /\nNext: /);
    assert.doesNotMatch(err.message, new RegExp(`${PASSWORD}|postgres://`));
    return true;
  });
}

// --- seed / reset environment -------------------------------------------------------

test("seed and reset environment guard: development and test pass", () => {
  assertSeedEnvironment({ NODE_ENV: "development" });
  assertSeedEnvironment({ NODE_ENV: "test" });
});

for (const [label, env] of [["production", { NODE_ENV: "production" }], ["unset", {}], ["staging", { NODE_ENV: "staging" }]]) {
  test(`seed and reset environment guard refuses NODE_ENV ${label}`, () => {
    assert.throws(() => assertSeedEnvironment(env), /NODE_ENV must be development or test[\s\S]*\nNext: /);
    assert.throws(() => assertSeedEnvironment(env, "reset"), /Refusing reset[\s\S]*npm run db:reset -- --yes/);
  });
}

// --- database allowlist -------------------------------------------------------------

test("database allowlist: glucoscope and glucoscope_test pass", async () => {
  await assertDatabaseAllowlist(stub("glucoscope"), { DATABASE_URL: "postgres://u@localhost/glucoscope" });
  await assertDatabaseAllowlist(stub("glucoscope_test"), { DATABASE_URL: "postgres://u@localhost/glucoscope_test" });
});

test("database allowlist refuses a malformed URL", async () => {
  await rejectsWith(assertDatabaseAllowlist(stub("glucoscope"), { DATABASE_URL: "postgres://u@localhost:notaport/glucoscope" }), /not a valid connection string/);
});

test("database allowlist refuses a database name that is not on the list", async () => {
  await rejectsWith(assertDatabaseAllowlist(stub("glucoscope"), { DATABASE_URL: "postgres://u@localhost/other" }), /not on the allowlist \(other\)/);
});

test("database allowlist refuses when the connected database differs from the URL", async () => {
  await rejectsWith(assertDatabaseAllowlist(stub("glucoscope_test"), { DATABASE_URL: "postgres://u@localhost/glucoscope" }), /connected database is not the allowlisted database/);
});

// --- test:db guards ------------------------------------------------------------------

test("test:db guards: the valid baseline passes", async () => {
  await assertTestDatabase(testDb, VALID);
});

test("test:db guard refuses an unset TEST_DATABASE_URL", async () => {
  await rejectsWith(assertTestDatabase(testDb, { ...VALID, TEST_DATABASE_URL: undefined }), /TEST_DATABASE_URL is unset/);
});

test("test:db guard refuses a URL whose parsed database name is not glucoscope_test", async () => {
  await rejectsWith(assertTestDatabase(testDb, { ...VALID, TEST_DATABASE_URL: `postgres://app:${PASSWORD}@localhost/glucoscope` }), /parsed database name is glucoscope\./);
});

test("test:db guard refuses a TEST_DATABASE_URL equal to DATABASE_URL", async () => {
  // Both name glucoscope_test, so only the equality guard can refuse this.
  await rejectsWith(assertTestDatabase(testDb, { ...VALID, DATABASE_URL: VALID.TEST_DATABASE_URL }), /TEST_DATABASE_URL equals DATABASE_URL/);
});

test("test:db guard refuses NODE_ENV=production", async () => {
  await rejectsWith(assertTestDatabase(testDb, { ...VALID, NODE_ENV: "production" }), /NODE_ENV is production/);
});

test("test:db guard refuses when current_database() is not glucoscope_test", async () => {
  await rejectsWith(assertTestDatabase(stub("glucoscope"), VALID), /connected database is glucoscope\./);
});

test("freshSchema issues no DROP when the guard fails", async () => {
  const queries = [];
  const client = { query: async (text) => { queries.push(text); return { rows: [{ name: "glucoscope" }] }; } };
  await rejectsWith(freshSchema(client, VALID), /connected database is glucoscope/);
  assert.deepEqual(queries, ["SELECT current_database() AS name"]);
});

test("freshSchema drops and recreates public only after the guard passes", async () => {
  const queries = [];
  const client = { query: async (text) => { queries.push(text); return { rows: [{ name: "glucoscope_test" }] }; } };
  await freshSchema(client, VALID);
  assert.deepEqual(queries, ["SELECT current_database() AS name", "DROP SCHEMA public CASCADE", "CREATE SCHEMA public"]);
});
