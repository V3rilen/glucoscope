import { test } from "node:test";
import assert from "node:assert/strict";
import { withClient } from "../src/models/db.js";

test("withClient does not return a client that is still in a transaction", async () => {
  await withClient(async (client) => {
    await client.query("BEGIN");
  });
  await withClient(async (client) => {
    const result = await client.query("SELECT 1 AS healthy");
    assert.equal(result.rows[0].healthy, 1);
  });
});

test("withClient destroys a client that still holds the migration advisory lock", async () => {
  await withClient(async (client) => {
    await client.query("SELECT pg_advisory_lock(739184203)");
  });
  await withClient(async (client) => {
    const result = await client.query("SELECT 1 AS healthy");
    assert.equal(result.rows[0].healthy, 1);
  });
});

test("withClient destroys a client after a connection error", async () => {
  await withClient(async (client) => {
    client.emit("error", Object.assign(new Error("simulated connection failure"), { code: "08006" }));
  });
  await withClient(async (client) => {
    const result = await client.query("SELECT 1 AS healthy");
    assert.equal(result.rows[0].healthy, 1);
  });
});
