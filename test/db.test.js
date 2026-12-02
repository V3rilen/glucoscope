// src/models/db.js exports (contracts.md § 5) and the database tripwire in
// test/setup.js.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { fakeDb, FAKE_DB_ERROR } from './helpers/db.js';
import { setNodeEnv } from './helpers/server.js';
import { takeTripwireHits } from './setup.js';

const restoreNodeEnv = setNodeEnv('test');
after(restoreNodeEnv);
const { query, checkConnection, withClient } = await import('../src/models/db.js');

test('query() passes the SQL text and the params array to the pool unchanged', async (t) => {
  const result = { rows: [{ n: 7 }], rowCount: 1 };
  const calls = fakeDb(t, () => result);
  const params = [7];
  const got = await query('SELECT $1::int AS n', params);
  assert.equal(got, result);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].text, 'SELECT $1::int AS n');
  assert.equal(calls[0].params, params);
});

test('query() lets a database error propagate to the caller', async (t) => {
  fakeDb(t, 'failing');
  await assert.rejects(query('SELECT 1'), { message: FAKE_DB_ERROR });
});

test('checkConnection() runs SELECT 1 and returns true when it succeeds', async (t) => {
  const calls = fakeDb(t, 'healthy');
  assert.equal(await checkConnection(), true);
  assert.deepEqual(calls.map((c) => c.text), ['SELECT 1']);
});

test('checkConnection() returns false and logs only a safe label and code when it fails', async (t) => {
  fakeDb(t, 'failing');
  const logged = t.mock.method(console, 'error', () => {});
  assert.equal(await checkConnection(), false);
  assert.equal(logged.mock.callCount(), 1);
  assert.deepEqual(logged.mock.calls[0].arguments, ['Database error (connection check)', 'unknown']);
});

test('the tripwire catches a query that reaches the real database', async (t) => {
  t.mock.method(console, 'error', () => {});
  // No fakeDb here on purpose. checkConnection swallows the tripwire's error,
  // so the hit count is what proves the tripwire fired.
  assert.equal(await checkConnection(), false);
  assert.equal(takeTripwireHits(), 1);
});

// A fake checked-out client that records the order of on / removeListener /
// query / release calls.
function fakeClient(t, { status = 'I', lockRows = 0 } = {}) {
  const events = [];
  const listeners = new Set();
  const client = {
    events,
    listeners,
    on(name, fn) { events.push(`on:${name}`); listeners.add(fn); },
    removeListener(name, fn) { events.push(`off:${name}`); listeners.delete(fn); },
    emit(name, err) { for (const fn of listeners) fn(err); },
    getTransactionStatus: () => status,
    query: async (text) => { events.push(`query:${text.includes('pg_locks') ? 'locks' : text}`); return { rowCount: lockRows, rows: [] }; },
    release: (err) => events.push(err ? 'release:destroy' : 'release:pool'),
  };
  t.mock.method(pg.Pool.prototype, 'connect', async () => client);
  return client;
}

test('withClient returns a clean client to the pool, removing its listener first', async (t) => {
  const client = fakeClient(t);
  assert.equal(await withClient(async () => 'done'), 'done');
  assert.deepEqual(client.events, ['on:error', 'query:locks', 'off:error', 'release:pool']);
  assert.equal(client.listeners.size, 0);
});

test('withClient destroys a client when its callback throws', async (t) => {
  const client = fakeClient(t);
  await assert.rejects(withClient(async () => { throw new Error('callback failed'); }), /callback failed/);
  assert.deepEqual(client.events, ['on:error', 'off:error', 'release:destroy']);
});

test('withClient destroys a client left in a transaction without querying it', async (t) => {
  const client = fakeClient(t, { status: 'T' });
  await withClient(async () => {});
  assert.deepEqual(client.events, ['on:error', 'off:error', 'release:destroy']);
});

test('withClient destroys a client that still holds an advisory lock', async (t) => {
  const client = fakeClient(t, { lockRows: 1 });
  await withClient(async () => {});
  assert.deepEqual(client.events, ['on:error', 'query:locks', 'off:error', 'release:destroy']);
});

test('withClient destroys a client after a connection error and logs code and label only', async (t) => {
  const client = fakeClient(t);
  const logged = t.mock.method(console, 'error', () => {});
  await withClient(async (c) => {
    c.emit('error', Object.assign(new Error('leak-sentinel@example.com'), { code: '57P01', detail: 'leak-sentinel' }));
  });
  assert.deepEqual(client.events, ['on:error', 'off:error', 'release:destroy']);
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [['Database error (checked-out client)', '57P01']]);
});

// waitForDatabase reads the URL captured when db.js was imported, so each case
// imports its own copy with DATABASE_URL set for that copy only.
async function importDb(url, tag) {
  const previous = process.env.DATABASE_URL;
  if (url === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = url;
  try { return await import(`../src/models/db.js?${tag}`); }
  finally { if (previous === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previous; }
}
const SENTINEL_URL = 'postgres://app:url-password-sentinel@db.invalid/glucoscope';

const PERMANENT_NEXT = {
  '28P01': 'Next: check DATABASE_URL and APP_DB_PASSWORD in .env',
  '28000': 'Next: check DATABASE_URL and APP_DB_PASSWORD in .env',
  '3D000': 'Next: check DATABASE_URL and APP_DB_PASSWORD in .env',
  ERR_INVALID_URL: 'Next: fix DATABASE_URL in .env (copy the format from .env.example)',
};
for (const [code, next] of Object.entries(PERMANENT_NEXT)) {
  test(`waitForDatabase fails fast on ${code}, with no cause and no message or detail`, async (t) => {
    const db = await importDb(SENTINEL_URL, `permanent-${code}`);
    const calls = fakeDb(t, () => { throw Object.assign(new Error('message-sentinel'), { code, detail: 'detail-sentinel' }); });
    await assert.rejects(db.waitForDatabase({ attempts: 5, delayMs: 0 }), (err) => {
      assert.ok(err instanceof db.DatabaseStartupError);
      assert.equal(err.cause, undefined);
      assert.ok(err.message.endsWith(`(${code}). ${next}`), err.message);
      assert.doesNotMatch(err.message, /sentinel|postgres:\/\//);
      return true;
    });
    assert.equal(calls.length, 1);
  });
}

test('waitForDatabase retries a transient error, then names the next step', async (t) => {
  const db = await importDb(SENTINEL_URL, 'transient');
  t.mock.method(console, 'log', () => {});
  const calls = fakeDb(t, () => { throw Object.assign(new Error('message-sentinel'), { code: '57P03' }); });
  await assert.rejects(db.waitForDatabase({ attempts: 3, delayMs: 0 }), (err) => {
    assert.equal(err.message, 'Could not reach the database after 3 attempts (57P03). Next: start the database with npm run db:up');
    assert.equal(err.cause, undefined);
    return true;
  });
  assert.equal(calls.length, 3);
});

test('waitForDatabase fails fast when DATABASE_URL is unset', async (t) => {
  const db = await importDb(undefined, 'unset');
  const calls = fakeDb(t, 'healthy');
  await assert.rejects(db.waitForDatabase({ attempts: 3, delayMs: 0 }), { message: 'DATABASE_URL is not set. Next: copy .env.example to .env' });
  assert.equal(calls.length, 0);
});
