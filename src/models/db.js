import pg from "pg";

const connectionString = process.env.DATABASE_URL;
const pool = new pg.Pool({
  connectionString,
  connectionTimeoutMillis: 5000,
  allowExitOnIdle: true,
});

function databaseLog(err, label) {
  if (err instanceof pg.DatabaseError) {
    console.error(`Database error (${label})`, err.code ?? "unknown");
  } else {
    console.error(`Database error (${label})`, err?.code ?? "unknown");
  }
}

// Without a listener, an error on an idle client would crash the process.
pool.on("error", (err) => {
  databaseLog(err, "idle pool client");
});

// Always pass values through $1-style placeholders, never string concatenation.
export function query(text, params) {
  return pool.query(text, params);
}

export async function checkConnection() {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch (err) {
    databaseLog(err, "connection check");
    return false;
  }
}

export async function withClient(fn) {
  const client = await pool.connect();
  let connectionError;
  const onError = (err) => {
    connectionError = err;
    databaseLog(err, "checked-out client");
  };
  client.on("error", onError);
  let originalError;
  try {
    return await fn(client);
  } catch (err) {
    originalError = err;
    throw err;
  } finally {
    // The error listener stays attached until release: pg emits "error" on a socket
    // failure, and with no listener that would be an uncaught exception.
    let dirty = Boolean(originalError || connectionError) || client.getTransactionStatus() !== "I";
    if (!dirty) {
      try {
        const locks = await client.query(
          "SELECT 1 FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'advisory'",
        );
        dirty = locks.rowCount > 0;
      } catch (err) {
        dirty = true;
        databaseLog(err, "client cleanup");
      }
    }
    client.removeListener("error", onError);
    // release(err) destroys the client instead of returning it to the pool.
    client.release(dirty ? new Error("withClient: client discarded") : undefined);
  }
}

export class DatabaseStartupError extends Error {}

const PERMANENT_ERRORS = {
  "28P01": "the password in DATABASE_URL was rejected",
  "28000": "the database refused this user (check the user name in DATABASE_URL)",
  "3D000": "the database named in DATABASE_URL does not exist",
  ERR_INVALID_URL: "DATABASE_URL is not a valid connection string",
};

function startupNext(code) {
  if (code === "28P01" || code === "28000" || code === "3D000") {
    return "Next: check DATABASE_URL and APP_DB_PASSWORD in .env";
  }
  if (code === "ERR_INVALID_URL") {
    return "Next: fix DATABASE_URL in .env (copy the format from .env.example)";
  }
  return "Next: start the database with npm run db:up";
}

export async function waitForDatabase({ attempts = 10, delayMs = 2000 } = {}) {
  if (!connectionString) {
    throw new DatabaseStartupError("DATABASE_URL is not set. Next: copy .env.example to .env");
  }
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await pool.query("SELECT 1");
      return;
    } catch (err) {
      lastError = err;
      const cause = PERMANENT_ERRORS[err.code];
      if (cause) {
        throw new DatabaseStartupError(`Could not connect to the database: ${cause} (${err.code}). ${startupNext(err.code)}`);
      }
      if (attempt < attempts) {
        console.log(`Waiting for database (attempt ${attempt} of ${attempts})...`);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  const code = lastError?.code ?? "unknown";
  throw new DatabaseStartupError(`Could not reach the database after ${attempts} attempts (${code}). ${startupNext(code)}`);
}
