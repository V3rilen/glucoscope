import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";

async function importDb(url, tag) {
  const previous = process.env.DATABASE_URL;
  if (url === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = url;
  try { return await import(`../src/models/db.js?${tag}`); }
  finally { if (previous === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previous; }
}

test("waitForDatabase succeeds against the test database", async () => {
  const db = await importDb(process.env.TEST_DATABASE_URL, "success");
  await db.waitForDatabase({ attempts: 1, delayMs: 0 });
});

test("waitForDatabase fails fast on an unset URL", async () => {
  const db = await importDb(undefined, "unset");
  await assert.rejects(db.waitForDatabase({ attempts: 1, delayMs: 0 }), /DATABASE_URL is not set.*Next:/s);
});

test("waitForDatabase retries and reports the next step after exhaustion", async () => {
  const db = await importDb("postgres://glucoscope_app:wrong@127.0.0.1:1/glucoscope_test", "retry");
  await assert.rejects(db.waitForDatabase({ attempts: 2, delayMs: 0 }), /after 2 attempts.*Next:/s);
});

test("checkConnection gives up on a silent TCP host", async () => {
  const sockets = new Set();
  const server = net.createServer((socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const db = await importDb(`postgres://user:password@127.0.0.1:${port}/glucoscope_test`, "silent");
  const started = Date.now();
  assert.equal(await db.checkConnection(), false);
  assert.ok(Date.now() - started < 15000);
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => server.close(resolve));
});
