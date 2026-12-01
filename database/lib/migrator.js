import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { refuse, fail, sqlState, logDatabaseError } from "./output.js";

const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;
const MARKER_RE = /^-- migrate:([a-z-]+)\s*$/;

async function filesIn(dir) {
  try { return (await fs.readdir(dir)).filter((f) => f.endsWith(".sql")).sort(); }
  catch (err) { if (err.code === "ENOENT") return []; throw err; }
}

function parseFile(filename, buffer) {
  const match = FILE_RE.exec(filename);
  if (!match) refuse(`Refusing migration: invalid file name ${filename}.`, "rename it to NNNN_short_snake_name.sql, then rerun npm run db:migrate.");
  const lines = buffer.toString("utf8").split(/\r?\n/);
  const markers = [];
  let i = 0;
  while (i < lines.length && lines[i].startsWith("-- migrate:")) {
    const marker = MARKER_RE.exec(lines[i]);
    if (!marker || !["destructive", "no-transaction"].includes(marker[1])) refuse(`Refusing migration ${filename}: unknown migration marker.`, "use only -- migrate:destructive or -- migrate:no-transaction on the first line.");
    markers.push(marker[1]); i += 1;
  }
  for (const line of lines.slice(i)) if (line.startsWith("-- migrate:")) refuse(`Refusing migration ${filename}: migration marker is misplaced.`, "move the marker to the first line or remove it, then rerun.");
  return { filename, version: Number(match[1]), buffer, checksum: crypto.createHash("sha256").update(buffer).digest("hex"), markers };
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
  const result = await client.query("SELECT indexrelid::regclass::text AS name FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND NOT i.indisvalid");
  if (result.rowCount) refuse(`Refusing migrations: invalid index ${result.rows[0].name} remains in public.`, `drop the invalid index concurrently, then rerun npm run db:migrate.`);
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
    if (!file) refuse(`Refusing migrations: applied file ${row.filename} is missing.`, "restore the file with its original name, or inspect the database and repair it with a new migration.");
    if (file.filename !== row.filename) refuse(`Refusing migrations: applied migration ${row.version} was renamed.`, "restore its original filename; applied migration files must never be renamed.");
    if (file.checksum !== row.checksum) refuse(`Refusing migrations: checksum mismatch for ${file.filename}.`, "restore the applied file exactly, then create a new migration for any change.");
  }
  const highest = appliedResult.rows.at(-1)?.version ?? 0;
  for (const file of migrationFiles) {
    if (!applied.has(file.version) && file.version < highest) refuse(`Refusing migrations: pending file ${file.filename} is below the highest applied version.`, "give the pending migration a new unused number above the applied versions.");
    if (file.markers.includes("destructive") && !confirmDestructive && !applied.has(file.version)) refuse(`Refusing destructive migration ${file.filename}: confirmation was not provided. No backup is taken until T-010.`, "rerun with --confirm-destructive after reviewing the migration.");
  }
  if (appliedResult.rowCount === 0 && await existingObjects(client) > 0) refuse("Refusing migrations: this database has tables but no migration history.", "rebuild it with npm run db:reset -- --yes in development, or restore its migration history before proceeding.");
  await checkInvalidIndexes(client);
  return migrationFiles.filter((file) => !applied.has(file.version));
}

async function transactionId(client, sql) { return (await client.query(sql)).rows[0].id; }

export async function applyMigrations(client, dir, options = {}) {
  const { transactional = false } = options;
  const pending = await planMigrations(client, dir, options);
  for (const file of pending) {
    const noTransaction = file.markers.includes("no-transaction");
    if (transactional && noTransaction) {
      refuse(`Refusing reset: ${file.filename} requires no transaction and cannot run atomically with reset.`, "remove the no-transaction marker or run db:migrate before resetting.");
    }
    try {
      if (noTransaction) {
        await client.query(file.buffer.toString("utf8"));
        await checkInvalidIndexes(client);
        await client.query("INSERT INTO public.schema_migrations (version, filename, checksum) VALUES ($1,$2,$3)", [file.version, file.filename, file.checksum]);
        continue;
      }
      if (!transactional) await client.query("BEGIN");
      const before = await transactionId(client, "SELECT pg_current_xact_id() AS id");
      await client.query(file.buffer.toString("utf8"));
      const status = client.getTransactionStatus?.() ?? "T";
      const after = await transactionId(client, "SELECT pg_current_xact_id_if_assigned() AS id");
      if (status !== "T" || String(before) !== String(after)) {
        if (!transactional) await client.query("ROLLBACK").catch((err) => logDatabaseError(err, "migration rollback"));
        refuse(`Refusing migration ${file.filename}: its statements ended the runner transaction; statements before its own COMMIT may already be committed but are not recorded.`, "inspect the schema and fix it by hand or with a new migration (db:reset in development); do not just rerun.");
      }
      await client.query("INSERT INTO public.schema_migrations (version, filename, checksum) VALUES ($1,$2,$3)", [file.version, file.filename, file.checksum]);
      if (!transactional) await client.query("COMMIT");
    } catch (err) {
      if (err?.kind === "refusal") throw err;
      if (!transactional && !noTransaction) await client.query("ROLLBACK").catch((rollbackErr) => logDatabaseError(rollbackErr, "migration rollback"));
      logDatabaseError(err, `migration ${file.filename}`);
      fail(`Migration ${file.filename} failed (SQLSTATE ${sqlState(err)}). Nothing from this file was applied or recorded.`, `nothing from ${file.filename} was applied or recorded. Fix the file, then rerun npm run db:migrate. To dry-run without committing in development: docker compose exec -T db psql -U glucoscope_app -d glucoscope -v ON_ERROR_STOP=1 -c BEGIN -f - -c ROLLBACK < database/migrations/${file.filename}`);
    }
  }
  return pending;
}
