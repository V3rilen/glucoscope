import path from "node:path";
import { withClient } from "../src/models/db.js";
import { withMigrationLock } from "./lib/lock.js";
import { runSeed } from "./lib/seeder.js";
import { assertDatabaseAllowlist, assertSeedEnvironment } from "./lib/guards.js";
import { printCliError } from "./lib/output.js";

const includeTest = process.argv.includes("--test");
try {
  await withClient(async (client) => withMigrationLock(client, async () => {
    if (includeTest) {
      assertSeedEnvironment();
      await assertDatabaseAllowlist(client);
    }
    await runSeed(client, { migrationDir: path.join(import.meta.dirname, "migrations"), seedPath: path.join(import.meta.dirname, "seed.sql"), testSeedPath: path.join(import.meta.dirname, "seed-test.sql"), includeTest });
  }));
} catch (err) { printCliError(err); }
