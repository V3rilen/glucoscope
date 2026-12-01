import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDatabase } from "./helpers/testDb.js";
import { withMigrationLock } from "../database/lib/lock.js";

let a;
let b;
let observer;
before(async () => { a = await connectTestDatabase(); b = await connectTestDatabase(); observer = await connectTestDatabase(); });
after(async () => { await a?.end(); await b?.end(); await observer?.end(); });

test("a second migration run waits for the advisory lock", async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let acquired;
  const acquiredPromise = new Promise((resolve) => { acquired = resolve; });
  const first = withMigrationLock(a, async () => { acquired(); return held; });
  await acquiredPromise;
  let finished = false;
  const second = withMigrationLock(b, async () => { finished = true; });
  for (let i = 0; i < 30; i += 1) {
    const lock = await observer.query("SELECT granted FROM pg_locks WHERE pid = $1 AND locktype = 'advisory'", [b.processID]);
    if (lock.rows.some((row) => !row.granted)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (i === 29) assert.fail("second client never waited for the advisory lock");
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(finished, false);
  release();
  await first;
  await second;
});
