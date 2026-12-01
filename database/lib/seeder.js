import fs from "node:fs/promises";
import { planMigrations } from "./migrator.js";
import { fail, logDatabaseError, refuse } from "./output.js";

export async function runSeed(client, { migrationDir, seedPath, testSeedPath, includeTest = false, transactional = false } = {}) {
  const pending = await planMigrations(client, migrationDir);
  if (pending.length) refuse("Refusing seed: migrations are pending.", "run npm run db:migrate, then rerun npm run db:seed.");
  const paths = [seedPath];
  if (includeTest) paths.push(testSeedPath);
  for (const file of paths) {
    try {
      const sql = await fs.readFile(file);
      if (!transactional) await client.query("BEGIN");
      const before = (await client.query("SELECT pg_current_xact_id() AS id")).rows[0].id;
      await client.query(sql.toString("utf8"));
      const status = client.getTransactionStatus?.() ?? "T";
      const after = (await client.query("SELECT pg_current_xact_id_if_assigned() AS id")).rows[0].id;
      if (status !== "T" || String(before) !== String(after)) {
        if (!transactional) await client.query("ROLLBACK").catch((rollbackErr) => logDatabaseError(rollbackErr, "seed rollback"));
        fail(`Seed ${file.split("/").at(-1)} ended its transaction and was not recorded.`, "inspect and fix the seed file, then rerun npm run db:seed.");
      }
      if (!transactional) await client.query("COMMIT");
    } catch (err) {
      if (err?.kind === "refusal" || err?.kind === "failure") throw err;
      if (!transactional) await client.query("ROLLBACK").catch((rollbackErr) => logDatabaseError(rollbackErr, "seed rollback"));
      logDatabaseError(err, `seed ${file.split("/").at(-1)}`);
      fail(`Seed ${file.split("/").at(-1)} failed (SQLSTATE ${err?.code ?? "unknown"}). No seed data was applied.`, "fix the seed file, then rerun npm run db:seed.");
    }
  }
}
