import { withClient } from "../src/models/db.js";
import { withMigrationLock } from "./lib/lock.js";
import { applyMigrations } from "./lib/migrator.js";
import { printCliError } from "./lib/output.js";
import { databasePaths } from "./lib/paths.js";

const { migrationDir } = databasePaths();
try {
  const applied = await withClient((client) => withMigrationLock(client, () => applyMigrations(client, migrationDir, { confirmDestructive: process.argv.includes("--confirm-destructive") })));
  console.log(applied.length ? `Applied ${applied.length} migration(s).` : "No pending migrations.");
} catch (err) { printCliError(err); }
