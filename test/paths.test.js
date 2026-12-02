// database/lib/paths.js: GLUCOSCOPE_DB_FIXTURE_DIR is honoured only when NODE_ENV is
// exactly "test"; everywhere else the db:* CLIs read database/.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { databasePaths } from "../database/lib/paths.js";

const repoDatabase = path.resolve(import.meta.dirname, "..", "database");
const real = {
  migrationDir: path.join(repoDatabase, "migrations"),
  seedPath: path.join(repoDatabase, "seed.sql"),
  testSeedPath: path.join(repoDatabase, "seed-test.sql"),
};

test("databasePaths reads database/ by default", () => {
  assert.deepEqual(databasePaths({}), real);
});

test("databasePaths uses GLUCOSCOPE_DB_FIXTURE_DIR when NODE_ENV=test", () => {
  const fixture = path.resolve("/tmp/fixture");
  assert.deepEqual(databasePaths({ NODE_ENV: "test", GLUCOSCOPE_DB_FIXTURE_DIR: fixture }), {
    migrationDir: path.join(fixture, "migrations"),
    seedPath: path.join(fixture, "seed.sql"),
    testSeedPath: path.join(fixture, "seed-test.sql"),
  });
});

for (const nodeEnv of ["production", "development", "staging", "Test", undefined]) {
  test(`databasePaths ignores GLUCOSCOPE_DB_FIXTURE_DIR when NODE_ENV is ${nodeEnv ?? "unset"}`, () => {
    assert.deepEqual(databasePaths({ NODE_ENV: nodeEnv, GLUCOSCOPE_DB_FIXTURE_DIR: "/tmp/fixture" }), real);
  });
}
