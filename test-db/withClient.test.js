// withClient against the real test database. Each test compares backend process
// IDs: a client released cleanly is reused by the next checkout (same pid); a
// discarded client is destroyed, so the next checkout gets a new backend.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDatabase, guardedTestUrl } from "./helpers/testDb.js";
import { MIGRATION_LOCK_KEY } from "../database/lib/lock.js";

let withClient;
let observer;

before(async () => {
  // Guards first (connectTestDatabase and guardedTestUrl both run them), then point
  // db.js at the test database, then import it.
  observer = await connectTestDatabase();
  process.env.DATABASE_URL = await guardedTestUrl();
  ({ withClient } = await import("../src/models/db.js"));
});
after(async () => { await observer?.end(); });

const backendPid = (client) => client.query("SELECT pg_backend_pid() AS pid").then((r) => r.rows[0].pid);
const nextPid = () => withClient(backendPid);

async function backendGone(pid) {
  for (let i = 0; i < 200; i += 1) {
    const result = await observer.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1", [pid]);
    if (!result.rowCount) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

test("withClient returns a clean client to the pool (positive control)", async () => {
  const first = await nextPid();
  assert.equal(await nextPid(), first);
});

test("withClient destroys a client left in a transaction", async () => {
  const pid = await withClient(async (client) => { await client.query("BEGIN"); return backendPid(client); });
  assert.notEqual(await nextPid(), pid);
  assert.ok(await backendGone(pid));
});

test("withClient destroys a client that still holds an advisory lock", async () => {
  const pid = await withClient(async (client) => { await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]); return backendPid(client); });
  assert.notEqual(await nextPid(), pid);
  assert.ok(await backendGone(pid));
  const locks = await observer.query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = $1", [MIGRATION_LOCK_KEY]);
  assert.equal(locks.rowCount, 0);
});

test("withClient destroys the client when fn throws, and rethrows the error", async () => {
  let pid;
  await assert.rejects(withClient(async (client) => { pid = await backendPid(client); throw new Error("callback failed"); }), /callback failed/);
  assert.notEqual(await nextPid(), pid);
});

test("withClient destroys the client after a connection error and logs code and label only", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const pid = await withClient(async (client) => {
    client.emit("error", Object.assign(new Error("leak-sentinel@example.com"), { code: "08006", detail: "leak-sentinel" }));
    return backendPid(client);
  });
  assert.notEqual(await nextPid(), pid);
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [["Database error (checked-out client)", "08006"]]);
});
