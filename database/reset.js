import path from "node:path";
import { withClient } from "../src/models/db.js";
import { withMigrationLock } from "./lib/lock.js";
import { applyMigrations, planMigrations } from "./lib/migrator.js";
import { runSeed } from "./lib/seeder.js";
import { assertDatabaseAllowlist, assertSeedEnvironment } from "./lib/guards.js";
import { logDatabaseError, printCliError, refuse } from "./lib/output.js";

try {
  await withClient((client) => withMigrationLock(client, async () => {
    assertSeedEnvironment(process.env, "reset");
    if (!process.argv.includes("--yes")) refuse("Refusing reset without --yes: this deletes all data.", "rerun with --yes to delete all data in the development database.");
    await assertDatabaseAllowlist(client);
    await client.query("BEGIN");
    try {
      await client.query("DROP SCHEMA public CASCADE");
      await client.query("CREATE SCHEMA public");
      const migrationDir = path.join(import.meta.dirname, "migrations");
      const pending = await planMigrations(client, migrationDir);
      if (pending.some((file) => file.markers.includes("no-transaction"))) {
        await client.query("COMMIT");
        await applyMigrations(client, migrationDir);
        await runSeed(client, { migrationDir, seedPath: path.join(import.meta.dirname, "seed.sql"), testSeedPath: path.join(import.meta.dirname, "seed-test.sql"), includeTest: true });
      } else {
        await applyMigrations(client, migrationDir, { transactional: true });
        await runSeed(client, { migrationDir, seedPath: path.join(import.meta.dirname, "seed.sql"), testSeedPath: path.join(import.meta.dirname, "seed-test.sql"), includeTest: true, transactional: true });
        await client.query("COMMIT");
      }
    } catch (err) {
      await client.query("ROLLBACK").catch((rollbackErr) => logDatabaseError(rollbackErr, "reset rollback"));
      throw err;
    }
  }));
} catch (err) { printCliError(err); }
