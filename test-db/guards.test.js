import { test } from "node:test";
import assert from "node:assert/strict";
import { assertDatabaseAllowlist, assertSeedEnvironment, assertTestDatabase } from "../database/lib/guards.js";
import { freshSchema } from "./helpers/testDb.js";

test("test database guards refuse production", () => {
  assert.throws(() => assertSeedEnvironment({ NODE_ENV: "production" }), /Next:/);
});

test("test database guards refuse an app database URL", async () => {
  const client = { query: async () => ({ rows: [{ name: "glucoscope" }] }) };
  await assert.rejects(assertTestDatabase(client, {
    NODE_ENV: "test",
    DATABASE_URL: "postgres://app@localhost/glucoscope",
    TEST_DATABASE_URL: "postgres://app@localhost/glucoscope",
  }), /Next:/);
});

test("seed environment guards refuse unset and staging", () => {
  assert.throws(() => assertSeedEnvironment({}), /Next:/);
  assert.throws(() => assertSeedEnvironment({ NODE_ENV: "staging" }), /Next:/);
});

test("database allowlist refuses a malformed or unrelated URL", async () => {
  const client = { query: async () => ({ rows: [{ name: "other" }] }) };
  await assert.rejects(assertDatabaseAllowlist(client, { DATABASE_URL: "not a URL" }), /Next:/);
  await assert.rejects(assertDatabaseAllowlist(client, { DATABASE_URL: "postgres://user@localhost/other" }), /Next:/);
});

test("test database guards reject every unsafe condition without exposing the URL", async () => {
  const password = "not-for-output";
  const base = {
    DATABASE_URL: "postgres://app@localhost/glucoscope",
    TEST_DATABASE_URL: `postgres://app:${password}@localhost/glucoscope_test`,
    NODE_ENV: "test",
  };
  await assert.rejects(assertTestDatabase({ query: async () => ({ rows: [{ name: "glucoscope_test" }] }) }, { ...base, TEST_DATABASE_URL: "postgres://app@localhost/other" }), /Next:/);
  await assert.rejects(assertTestDatabase({ query: async () => ({ rows: [{ name: "glucoscope_test" }] }) }, { ...base, TEST_DATABASE_URL: base.DATABASE_URL }), /Next:/);
  await assert.rejects(assertTestDatabase({ query: async () => ({ rows: [{ name: "glucoscope_test" }] }) }, { ...base, NODE_ENV: "production" }), /Next:/);
  await assert.rejects(assertTestDatabase({ query: async () => ({ rows: [{ name: "other" }] }) }, base), /Next:/);
  for (const env of [base, { ...base, TEST_DATABASE_URL: base.DATABASE_URL }, { ...base, NODE_ENV: "production" }]) {
    try { await assertTestDatabase({ query: async () => ({ rows: [{ name: "other" }] }) }, env); } catch (err) {
      assert.doesNotMatch(String(err), /not-for-output|postgres:\/\//);
    }
  }
});

test("freshSchema checks the test database before issuing DROP", async () => {
  const queries = [];
  const client = { query: async (text) => { queries.push(text); return { rows: [{ name: "other" }] }; } };
  await assert.rejects(freshSchema(client, {
    NODE_ENV: "test",
    DATABASE_URL: "postgres://app@localhost/glucoscope",
    TEST_DATABASE_URL: "postgres://app@localhost/glucoscope_test",
  }), /Next:/);
  assert.deepEqual(queries, ["SELECT current_database() AS name"]);
});
