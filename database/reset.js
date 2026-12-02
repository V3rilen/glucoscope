import { withClient } from "../src/models/db.js";
import { withMigrationLock } from "./lib/lock.js";
import { applyMigrations, planMigrations, transactionCommitted } from "./lib/migrator.js";
import { runSeed } from "./lib/seeder.js";
import { assertDatabaseAllowlist, assertSeedEnvironment } from "./lib/guards.js";
import { fail, logDatabaseError, printCliError, refuse } from "./lib/output.js";
import { databasePaths } from "./lib/paths.js";

const RERUN = "npm run db:reset -- --yes";
// --yes already confirms deleting every row, so reset also applies
// -- migrate:destructive files without a separate --confirm-destructive.
const options = { confirmDestructive: true, rerun: RERUN };

try {
  // The NODE_ENV and --yes guards need no database, so they refuse before connecting.
  assertSeedEnvironment(process.env, "reset");
  if (!process.argv.includes("--yes")) refuse("Refusing reset without --yes: this deletes all data.", `rerun as ${RERUN} to delete all data in the development database.`);
  await withClient((client) => withMigrationLock(client, async () => {
    await assertDatabaseAllowlist(client);
    const paths = databasePaths();
    await client.query("BEGIN");
    const resetTransaction = (await client.query("SELECT pg_current_xact_id() AS id")).rows[0].id;
    let atomic = true;
    try {
      await client.query("DROP SCHEMA public CASCADE");
      await client.query("CREATE SCHEMA public");
      const pending = await planMigrations(client, paths.migrationDir, options);
      if (pending.some((file) => file.markers.includes("no-transaction"))) {
        // A no-transaction migration cannot run inside this transaction, so the
        // drop and create are committed first and the rest is not atomic.
        atomic = false;
        await client.query("COMMIT");
        await applyMigrations(client, paths.migrationDir, options);
        await runSeed(client, { ...paths, includeTest: true, rerun: RERUN });
      } else {
        await applyMigrations(client, paths.migrationDir, { ...options, transactional: true });
        await runSeed(client, { ...paths, includeTest: true, transactional: true, rerun: RERUN });
        await client.query("COMMIT");
      }
    } catch (err) {
      // Never trust the transaction status after an error (see transactionCommitted).
      await client.query("ROLLBACK").catch((rollbackErr) => logDatabaseError(rollbackErr, "reset rollback"));
      // A file's own COMMIT inside the single reset transaction commits the drop too.
      if (atomic && await transactionCommitted(client, resetTransaction)) {
        fail("Reset failed after a migration or seed file ran its own COMMIT, so part of the reset (including the schema drop) may already be committed and the database may be part-built.", `remove the transaction statements from that file, then rerun ${RERUN}.`);
      }
      throw err;
    }
  }));
  console.log("Reset complete.");
} catch (err) { printCliError(err); }
