// Closes the T-006 /health hang: a database host that accepts TCP but never replies.
// No PostgreSQL and no TEST_DATABASE_URL needed. This file runs in its own process
// (node --test), so DATABASE_URL is set before db.js is first imported.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import http from "node:http";

let silent;
const sockets = new Set();
let accepted = 0;
let db;
let server;

before(async () => {
  silent = net.createServer((socket) => { accepted += 1; sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  process.env.DATABASE_URL = `postgres://user:password@127.0.0.1:${silent.address().port}/glucoscope_test`;
  process.env.SESSION_SECRET = "test-only-session-secret-0123456789abcdef"; // src/app.js requires one (T-015)
  db = await import("../src/models/db.js");
  const { default: app } = await import("../src/app.js");
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
});

after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => silent?.close(resolve));
});

test("checkConnection and /health give up within the bound on a silent host", { timeout: 30000 }, async (t) => {
  t.mock.method(console, "error", () => {});
  const started = Date.now();
  assert.equal(await db.checkConnection(), false);
  assert.ok(Date.now() - started < 15000, `checkConnection took ${Date.now() - started} ms`);

  const before = accepted;
  const healthStarted = Date.now();
  const response = await new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${server.address().port}/health`, resolve).on("error", reject);
  });
  let body = "";
  for await (const chunk of response) body += chunk;
  assert.ok(Date.now() - healthStarted < 15000, `/health took ${Date.now() - healthStarted} ms`);
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(body), { status: "unavailable" });
  // The silent server accepted the connections, so the timeout path ran, not a
  // fast ECONNREFUSED.
  assert.ok(accepted > before && before > 0, `accepted connections: ${before} then ${accepted}`);
});
