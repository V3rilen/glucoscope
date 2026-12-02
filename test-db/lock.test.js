import { test, before, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { connectTestDatabase, fixtureDir, freshSchema, historyVersions, removeDir, tableExists, waitForLockWaiter } from "./helpers/testDb.js";
import { MIGRATION_LOCK_KEY, withMigrationLock } from "../database/lib/lock.js";
import { applyMigrations } from "../database/lib/migrator.js";

let a;
let b;
let observer;
let root;

before(async () => { a = await connectTestDatabase(); b = await connectTestDatabase(); observer = await connectTestDatabase(); });
beforeEach(async () => {
  await freshSchema(observer);
  root = await fixtureDir({ migrations: { "0001_probe.sql": "CREATE TABLE lock_probe (id integer);" } });
});
afterEach(async () => { await removeDir(root); });
after(async () => { await a?.end(); await b?.end(); await observer?.end(); });

const lockHeld = async (client) => (await observer.query(
  "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted AND objid = $2 AND pid = $1",
  [client.processID, MIGRATION_LOCK_KEY],
)).rows[0].n > 0;

test("a second migration run waits on the advisory lock until the first releases it", { timeout: 30000 }, async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let acquired;
  const acquiredPromise = new Promise((resolve) => { acquired = resolve; });
  const first = withMigrationLock(a, async () => { acquired(); await held; });
  await acquiredPromise;

  const second = withMigrationLock(b, () => applyMigrations(b, path.join(root, "migrations")));
  await waitForLockWaiter(observer, { pid: b.processID, settled: second });
  assert.equal(await tableExists(observer, "lock_probe"), false, "B applied a migration while A held the lock");
  assert.deepEqual(await historyVersions(observer), []);

  release();
  await first;
  await second;
  assert.deepEqual(await historyVersions(observer), [1]);
  assert.equal(await lockHeld(a), false);
  assert.equal(await lockHeld(b), false);
});

test("the lock is released when the work throws, and the original error is kept", async () => {
  await assert.rejects(withMigrationLock(a, async () => { throw new Error("work failed"); }), /work failed/);
  assert.equal(await lockHeld(a), false);
});
