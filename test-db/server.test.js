import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import http from "node:http";

test("server exits without listening when the database rejects the password", async () => {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url),
    env: { PATH: process.env.PATH, NODE_ENV: "test", PORT: "39871", DATABASE_URL: "postgres://wrong:wrong@127.0.0.1:5432/glucoscope" },
  });
  let output = "";
  child.stderr.on("data", (chunk) => { output += chunk; });
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 1);
  assert.match(output, /Next:/);
  assert.doesNotMatch(output, /wrong/);
});

test("server waits for a healthy database, listens, and serves health", async () => {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url),
    env: { PATH: process.env.PATH, NODE_ENV: "test", PORT: String(port), DATABASE_URL: process.env.TEST_DATABASE_URL },
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server did not listen: ${output}`)), 10000);
      child.stdout.on("data", () => { if (output.includes(`Glucoscope listening on port ${port}`)) { clearTimeout(timer); resolve(); } });
      child.once("exit", (code) => reject(new Error(`server exited ${code}: ${output}`)));
    });
    const response = await new Promise((resolve, reject) => {
      const request = http.get(`http://127.0.0.1:${port}/health`, resolve);
      request.on("error", reject);
    });
    let body = "";
    for await (const chunk of response) body += chunk;
    assert.equal(response.statusCode, 200);
    assert.equal(body, '{"status":"ok"}');
  } finally { child.kill("SIGTERM"); }
});

test("server exits 1 when DATABASE_URL is unset", async () => {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url),
    env: { PATH: process.env.PATH, NODE_ENV: "test", PORT: "39872" },
  });
  let output = "";
  child.stderr.on("data", (chunk) => { output += chunk; });
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 1);
  assert.match(output, /DATABASE_URL is not set/);
  assert.match(output, /Next:/);
});
