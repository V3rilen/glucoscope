import { test } from "node:test";
import assert from "node:assert/strict";
import { refuse } from "../database/lib/output.js";

test("refuse requires a non-empty next step", () => {
  assert.throws(() => refuse("reason", ""), /Next step is required/);
});
