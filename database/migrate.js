import path from "node:path";
import { withClient } from "../src/models/db.js";
import { withMigrationLock } from "./lib/lock.js";
import { applyMigrations } from "./lib/migrator.js";
import { printCliError } from "./lib/output.js";

try {
  await withClient((client) => withMigrationLock(client, () => applyMigrations(client, path.join(import.meta.dirname, "migrations"), { confirmDestructive: process.argv.includes("--confirm-destructive") })));
} catch (err) { printCliError(err); }
