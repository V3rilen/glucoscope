import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { refuse, fail, sqlState, logDatabaseError } from "./output.js";

const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;
const MARKER_RE = /^-- migrate:([a-z-]+)\s*$/;
// Anything that looks like a marker, including near-misses such as "--migrate:",
// "-- Migrate:" or a byte-order mark before line 1. A near-miss is refused rather
// than silently ignored, so a typo can't drop a destructive marker.
const MARKER_LIKE_RE = /^\uFEFF?\s*--\s*migrate\s*:/i;
const KNOWN_MARKERS = ["destructive", "no-transaction"];

async function filesIn(dir) {
  try { return (await fs.readdir(dir)).filter((f) => f.endsWith(".sql")).sort(); }
  catch (err) { if (err.code === "ENOENT") return []; throw err; }
}

function parseFile(filename, buffer) {
  const match = FILE_RE.exec(filename);
  if (!match) refuse(`Refusing migration: invalid file name ${filename}.`, "rename it to NNNN_short_snake_name.sql, then rerun npm run db:migrate.");
  const version = Number(match[1]);
  if (version < 1) refuse(`Refusing migration ${filename}: version 0000 is not allowed.`, "number migrations from 0001, then rerun npm run db:migrate.");
  const lines = buffer.toString("utf8").split(/\r?\n/);
  const markers = [];
  let i = 0;
  while (i < lines.length && MARKER_LIKE_RE.test(lines[i])) {
    const marker = MARKER_RE.exec(lines[i]);
    if (!marker || !KNOWN_MARKERS.includes(marker[1])) refuse(`Refusing migration ${filename}: unknown or malformed migration marker on line ${i + 1}.`, "use exactly -- migrate:destructive or -- migrate:no-transaction at the top of the file, then rerun.");
    markers.push(marker[1]); i += 1;
  }
  for (const [offset, line] of lines.slice(i).entries()) {
    if (MARKER_LIKE_RE.test(line)) refuse(`Refusing migration ${filename}: migration marker is misplaced on line ${i + offset + 1}.`, "move the marker to the top of the file or remove it, then rerun.");
  }
  return { filename, version, buffer, checksum: crypto.createHash("sha256").update(buffer).digest("hex"), markers };
}

async function readFiles(dir) {
  const names = await filesIn(dir);
  const parsed = [];
  const versions = new Set();
  for (const filename of names) {
    const item = parseFile(filename, await fs.readFile(path.join(dir, filename)));
    if (versions.has(item.version)) refuse(`Refusing migrations: duplicate version ${String(item.version).padStart(4, "0")}.`, "give each migration a unique four-digit number, then rerun.");
    versions.add(item.version); parsed.push(item);
  }
  return parsed.sort((a, b) => a.version - b.version);
}

async function checkInvalidIndexes(client) {
  const result = await client.query("SELECT quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT i.indisvalid ORDER BY 1");
  if (result.rowCount) {
    const name = result.rows[0].name;
    refuse(`Refusing migrations: invalid index ${name} remains in public (left by a failed no-transaction migration).`, `run DROP INDEX CONCURRENTLY ${name}; then fix the migration and rerun npm run db:migrate.`);
  }
}

async function existingObjects(client) {
  const result = await client.query("SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S') AND c.relname <> 'schema_migrations'");
  return result.rows[0].count;
}

export async function ensureHistory(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (version integer PRIMARY KEY CHECK (version BETWEEN 1 AND 9999), filename text NOT NULL UNIQUE, checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'), applied_at timestamptz NOT NULL DEFAULT now())`);
}

export async function planMigrations(client, dir, { confirmDestructive = false } = {}) {
  const migrationFiles = await readFiles(dir);
  await ensureHistory(client);
  const appliedResult = await client.query("SELECT version, filename, checksum FROM public.schema_migrations ORDER BY version");
  const applied = new Map(appliedResult.rows.map((row) => [row.version, row]));
  const byVersion = new Map(migrationFiles.map((m) => [m.version, m]));
  for (const row of applied.values()) {
    const file = byVersion.get(row.version);
    if (!file) refuse(`Refusing migrations: applied file ${row.filename} is missing.`, `restore database/migrations/${row.filename} exactly as it was applied, then rerun.`);
    if (file.filename !== row.filename) refuse(`Refusing migrations: applied migration ${row.version} was renamed.`, `restore its original filename ${row.filename}; applied migration files must never be renamed.`);
    if (file.checksum !== row.checksum) refuse(`Refusing migrations: checksum mismatch for ${file.filename}.`, "restore the applied file exactly, then create a new migration for any change.");
  }
  const highest = appliedResult.rows.at(-1)?.version ?? 0;
  for (const file of migrationFiles) {
    if (!applied.has(file.version) && file.version < highest) refuse(`Refusing migrations: pending file ${file.filename} is below the highest applied version.`, "give the pending migration a new unused number above the applied versions.");
    if (file.markers.includes("destructive") && !confirmDestructive && !applied.has(file.version)) refuse(`Refusing destructive migration ${file.filename}: confirmation was not provided. No backup is taken until T-010.`, "review the migration, then rerun npm run db:migrate -- --confirm-destructive.");
  }
  if (appliedResult.rowCount === 0 && await existingObjects(client) > 0) refuse("Refusing migrations: this database has tables but no migration history.", "rebuild it with npm run db:reset -- --yes in development, or restore its migration history before proceeding.");
  await checkInvalidIndexes(client);
  return migrationFiles.filter((file) => !applied.has(file.version));
}

async function transactionId(client, sql) { return (await client.query(sql)).rows[0].id; }

async function record(client, file) {
  await client.query("INSERT INTO public.schema_migrations (version, filename, checksum) VALUES ($1,$2,$3)", [file.version, file.filename, file.checksum]);
}

// The command the maintainer reruns after fixing a file: db:migrate, or db:reset
// when the migration ran as part of a reset.
const DEFAULT_RERUN = "npm run db:migrate";

// Was the transaction with this ID committed? Asked after a failure has been rolled
// back, to tell whether a file's own COMMIT already committed the runner's (or
// reset's) transaction, as in "COMMIT; BEGIN; <error>". An unknown answer counts as
// committed, so the maintainer is never told that nothing was applied when it was.
//
// Error paths never trust client.getTransactionStatus(): pg rejects a failed query
// on the server's ErrorResponse, before the ReadyForQuery that updates the status,
// so it can still show the state from before the failure. They always send ROLLBACK
// (harmless outside a transaction) and ask the server instead.
export async function transactionCommitted(client, id) {
  if (id === undefined) return false;
  try {
    const result = await client.query("SELECT pg_xact_status($1::xid8) AS status", [String(id)]);
    // Only a definite "aborted" means nothing committed; NULL or "in progress" do not.
    return result.rows[0].status !== "aborted";
  } catch (err) {
    logDatabaseError(err, "migration transaction status");
    return true;
  }
}

const DRY_RUN = (filename) => `To dry-run without committing in development: docker compose exec -T db psql -U glucoscope_app -d glucoscope -v ON_ERROR_STOP=1 -c BEGIN -f - -c ROLLBACK < database/migrations/${filename}`;

export async function applyMigrations(client, dir, options = {}) {
  const { transactional = false, rerun = DEFAULT_RERUN } = options;
  // Every file is validated before any file is applied.
  const pending = await planMigrations(client, dir, options);
  for (const file of pending) {
    const noTransaction = file.markers.includes("no-transaction");
    if (transactional && noTransaction) {
      refuse(`Refusing reset: ${file.filename} requires no transaction and cannot run atomically with reset.`, "remove the no-transaction marker or run db:migrate before resetting.");
    }
    if (noTransaction) {
      await applyWithoutTransaction(client, file, rerun);
      continue;
    }
    let before;
    try {
      if (!transactional) await client.query("BEGIN");
      before = await transactionId(client, "SELECT pg_current_xact_id() AS id");
      await client.query(file.buffer.toString("utf8"));
      const status = client.getTransactionStatus();
      const after = await transactionId(client, "SELECT pg_current_xact_id_if_assigned() AS id");
      if (status !== "T" || String(before) !== String(after)) {
        if (!transactional) await client.query("ROLLBACK").catch((err) => logDatabaseError(err, "migration rollback"));
        refuse(`Refusing migration ${file.filename}: its statements ended the runner transaction; statements before its own COMMIT may already be committed but are not recorded.`, "inspect the schema and fix it by hand or with a new migration (db:reset in development); do not just rerun.");
      }
      await record(client, file);
      if (!transactional) await client.query("COMMIT");
    } catch (err) {
      if (err?.kind === "refusal") throw err;
      logDatabaseError(err, `migration ${file.filename}`);
      // In reset's single transaction the caller rolls back and checks this itself.
      if (transactional) fail(`Migration ${file.filename} failed (SQLSTATE ${sqlState(err)}). Nothing was recorded.`, `fix the file, then rerun ${rerun}. ${DRY_RUN(file.filename)}`);
      await client.query("ROLLBACK").catch((rollbackErr) => logDatabaseError(rollbackErr, "migration rollback"));
      if (await transactionCommitted(client, before)) fail(`Migration ${file.filename} failed (SQLSTATE ${sqlState(err)}) after ending the runner transaction itself. Statements before its own COMMIT may already be committed; nothing was recorded.`, "inspect the schema and fix it by hand or with a new migration (db:reset in development); do not just rerun.");
      fail(`Migration ${file.filename} failed (SQLSTATE ${sqlState(err)}). Its transaction was rolled back and nothing was recorded.`, `fix the file, then rerun ${rerun}. ${DRY_RUN(file.filename)}`);
    }
  }
  return pending;
}

async function applyWithoutTransaction(client, file, rerun) {
  try {
    await client.query(file.buffer.toString("utf8"));
  } catch (err) {
    logDatabaseError(err, `migration ${file.filename}`);
    // The file may have opened a transaction before failing (see transactionCommitted).
    await client.query("ROLLBACK").catch((rollbackErr) => logDatabaseError(rollbackErr, "migration rollback"));
    fail(`Migration ${file.filename} failed (SQLSTATE ${sqlState(err)}). It ran outside a transaction, so it may have left changes behind, such as an invalid index; nothing was recorded.`, `inspect the schema, drop any invalid index with DROP INDEX CONCURRENTLY, fix the file, then rerun ${rerun}.`);
  }
  if (client.getTransactionStatus() !== "I") {
    await client.query("ROLLBACK").catch((err) => logDatabaseError(err, "migration rollback"));
    refuse(`Refusing migration ${file.filename}: a no-transaction migration left a transaction open; it was rolled back and not recorded.`, `remove BEGIN/transaction statements from the no-transaction file, then rerun ${rerun}.`);
  }
  await checkInvalidIndexes(client);
  await record(client, file);
}
