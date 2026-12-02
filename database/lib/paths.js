import path from "node:path";

// Where db:migrate, db:seed and db:reset read their SQL files.
//
// GLUCOSCOPE_DB_FIXTURE_DIR lets test:db point the CLIs at a temporary fixture
// folder, so tests never write into database/migrations/. It is honoured only when
// NODE_ENV is "test"; in every other environment the CLIs read database/.
export function databasePaths(env = process.env) {
  const base = env.NODE_ENV === "test" && env.GLUCOSCOPE_DB_FIXTURE_DIR
    ? path.resolve(env.GLUCOSCOPE_DB_FIXTURE_DIR)
    : path.resolve(import.meta.dirname, "..");
  return {
    migrationDir: path.join(base, "migrations"),
    seedPath: path.join(base, "seed.sql"),
    testSeedPath: path.join(base, "seed-test.sql"),
  };
}
