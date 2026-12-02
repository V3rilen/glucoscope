import fs from "node:fs/promises";
import path from "node:path";
import { planMigrations, transactionCommitted } from "./migrator.js";
import { fail, logDatabaseError, refuse, sqlState } from "./output.js";

export async function runSeed(client, { migrationDir, seedPath, testSeedPath, includeTest = false, transactional = false, rerun = includeTest ? "npm run db:seed -- --test" : "npm run db:seed" } = {}) {
  const history = await client.query("SELECT to_regclass('public.schema_migrations') AS name");
  if (!history.rows[0].name) refuse("Refusing seed: the database has no migration history.", `run npm run db:migrate, then rerun ${rerun}.`);
  // confirmDestructive only affects validation here: seed never applies a migration,
  // so a pending destructive file is reported as pending, not as unconfirmed.
  const pending = await planMigrations(client, migrationDir, { confirmDestructive: true });
  if (pending.length) refuse("Refusing seed: migrations are pending.", `run npm run db:migrate, then rerun ${rerun}.`);
  const paths = [seedPath];
  if (includeTest) paths.push(testSeedPath);
  for (const file of paths) {
    const name = path.basename(file);
    let before;
    try {
      const sql = await fs.readFile(file);
      if (!transactional) await client.query("BEGIN");
      before = (await client.query("SELECT pg_current_xact_id() AS id")).rows[0].id;
      await client.query(sql.toString("utf8"));
      const status = client.getTransactionStatus();
      const after = (await client.query("SELECT pg_current_xact_id_if_assigned() AS id")).rows[0].id;
      if (status !== "T" || String(before) !== String(after)) {
        if (!transactional) await client.query("ROLLBACK").catch((rollbackErr) => logDatabaseError(rollbackErr, "seed rollback"));
        fail(`Seed ${name} ended its own transaction; statements before its own COMMIT may already be committed.`, `remove transaction statements from the seed file, inspect the data, then rerun ${rerun}.`);
      }
      if (!transactional) await client.query("COMMIT");
    } catch (err) {
      if (err?.kind === "refusal" || err?.kind === "failure") throw err;
      logDatabaseError(err, `seed ${name}`);
      if (!transactional) {
        // Never trust the transaction status after an error (see transactionCommitted).
        await client.query("ROLLBACK").catch((rollbackErr) => logDatabaseError(rollbackErr, "seed rollback"));
        if (await transactionCommitted(client, before)) fail(`Seed ${name} failed (SQLSTATE ${sqlState(err)}) after ending its own transaction; statements before its own COMMIT may already be committed.`, `remove transaction statements from the seed file, inspect the data, then rerun ${rerun}.`);
      }
      fail(`Seed ${name} failed (SQLSTATE ${sqlState(err)}). Its transaction was rolled back.`, `fix the seed file, then rerun ${rerun}.`);
    }
  }
}
