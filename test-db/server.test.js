// server.js startup, spawned. Each child gets a free port, an explicit env
// allowlist (never process.env), and each failure case asserts nothing listened.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import http from "node:http";
import path from "node:path";
import { guardedTestUrl } from "./helpers/testDb.js";

const GOOD_SECRET = "test-only-session-secret-0123456789abcdef";
const repoRoot = path.resolve(import.meta.dirname, "..");
let testUrl;
before(async () => { testUrl = await guardedTestUrl(); });

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function startServer(env) {
  const child = spawn(process.execPath, ["server.js"], { cwd: repoRoot, env: { PATH: process.env.PATH, NODE_ENV: "test", SESSION_SECRET: GOOD_SECRET, ...env } });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.on("close", (code) => resolve(code)));
  // A server that should have exited but is still running fails the test within
  // the bound, and is killed so it never outlives the suite.
  const exitWithin = (ms) => Promise.race([
    exited,
    new Promise((_, reject) => setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`server was still running after ${ms} ms: ${output}`));
    }, ms).unref()),
  ]);
  return { child, exited, exitWithin, output: () => output };
}

// Resolves true if something accepts a TCP connection on the port.
function listening(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

test("server exits 1 at once without listening when the database rejects the password", async () => {
  const port = await freePort();
  const url = new URL(testUrl);
  url.password = "wrong-password-sentinel";
  const started = Date.now();
  const server = startServer({ PORT: String(port), DATABASE_URL: url.toString() });
  // Ten retries would take at least 18 s.
  assert.equal(await server.exitWithin(10000), 1);
  assert.ok(Date.now() - started < 10000, `took ${Date.now() - started} ms`);
  assert.match(server.output(), /\(28P01\)\. Next: check DATABASE_URL and APP_DB_PASSWORD in \.env/);
  assert.doesNotMatch(server.output(), /wrong-password-sentinel|postgres:\/\/|listening/);
  assert.equal(await listening(port), false);
});

test("server exits 1 without listening when DATABASE_URL is unset", async () => {
  const port = await freePort();
  const server = startServer({ PORT: String(port) });
  assert.equal(await server.exitWithin(10000), 1);
  assert.match(server.output(), /DATABASE_URL is not set\. Next: copy \.env\.example to \.env/);
  assert.equal(await listening(port), false);
});

test("server waits for a healthy database, listens, and /health returns 200", async () => {
  const port = await freePort();
  const server = startServer({ PORT: String(port), DATABASE_URL: testUrl });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server did not listen: ${server.output()}`)), 15000);
      server.child.stdout.on("data", () => { if (server.output().includes(`Glucoscope listening on port ${port}`)) { clearTimeout(timer); resolve(); } });
      server.exited.then((code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${server.output()}`)); });
    });
    const response = await new Promise((resolve, reject) => { http.get(`http://127.0.0.1:${port}/health`, resolve).on("error", reject); });
    let body = "";
    for await (const chunk of response) body += chunk;
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(body), { status: "ok" });
  } finally {
    server.child.kill("SIGTERM");
    await server.exited;
  }
});

const badSecrets = [
  ["unset", undefined],
  ["31 characters", "a".repeat(31)],
  ["the .env.example placeholder", "change-me-to-a-long-random-string-of-at-least-32-characters"],
];
for (const [name, secret] of badSecrets) {
  test(`server exits 1 with a Next: line and never prints the value when SESSION_SECRET is ${name}`, async () => {
    const port = await freePort();
    const env = { PORT: String(port), DATABASE_URL: testUrl, SESSION_SECRET: secret };
    const server = startServer(env);
    assert.equal(await server.exitWithin(10000), 1);
    assert.match(server.output(), /SESSION_SECRET.*Next: set SESSION_SECRET in \.env/s);
    if (secret) assert.ok(!server.output().includes(secret));
    assert.equal(await listening(port), false);
  });
}

test("a 32 character SESSION_SECRET starts the server (AC13)", async () => {
  const port = await freePort();
  const server = startServer({ PORT: String(port), DATABASE_URL: testUrl, SESSION_SECRET: "b".repeat(32) });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server did not listen: ${server.output()}`)), 15000);
      server.child.stdout.on("data", () => { if (server.output().includes(`Glucoscope listening on port ${port}`)) { clearTimeout(timer); resolve(); } });
      server.exited.then((code) => { clearTimeout(timer); reject(new Error(`server exited ${code}: ${server.output()}`)); });
    });
  } finally {
    server.child.kill("SIGTERM");
    await server.exited;
  }
});
