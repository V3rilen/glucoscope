import { withClient } from "../src/models/db.js";
import { withMigrationLock } from "./lib/lock.js";
import { runSeed } from "./lib/seeder.js";
import { assertDatabaseAllowlist, assertSeedEnvironment } from "./lib/guards.js";
import { printCliError } from "./lib/output.js";
import { databasePaths } from "./lib/paths.js";

const includeTest = process.argv.includes("--test");
try {
  // Every --test guard runs before any seed file is opened. The NODE_ENV guard
  // needs no database, so it refuses before connecting.
  if (includeTest) assertSeedEnvironment();
  await withClient(async (client) => withMigrationLock(client, async () => {
    if (includeTest) await assertDatabaseAllowlist(client);
    await runSeed(client, { ...databasePaths(), includeTest });
  }));
  console.log(includeTest ? "Seeded default and test data." : "Seeded default data.");
} catch (err) { printCliError(err); }
