import pg from 'pg';
import connectPgSimple from 'connect-pg-simple';
import session from 'express-session';

// Its own pool, isolated from db.js: pinned to UTC (the session table's
// expire column is timestamp without time zone) and capped small.
function storeLog(err, label) {
  console.error(`Session store error (${label})`, err?.code ?? 'unknown');
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  options: '-c TimeZone=UTC',
  max: 5,
  connectionTimeoutMillis: 5000,
  allowExitOnIdle: true,
});
pool.on('error', (err) => storeLog(err, 'idle pool client'));

// Seconds. Off under NODE_ENV=test so no timer reaches the test tripwire.
export const storeOptions = {
  tableName: 'session',
  createTableIfMissing: false,
  pruneSessionInterval: process.env.NODE_ENV === 'test' ? false : 15 * 60,
  // The library default logs the whole error object (I9).
  errorLog: (label, err) => storeLog(err, String(label).replace(/:$/, '')),
};

const PgStore = connectPgSimple(session);
export const store = new PgStore({ ...storeOptions, pool });
export { pool as storePool };

// close() ends the pool only when the store created it, so end it here.
let closing;
export function closeSessionStore() {
  closing ??= (async () => {
    store.close();
    await pool.end();
  })();
  return closing;
}
