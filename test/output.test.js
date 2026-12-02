import { test } from "node:test";
import assert from "node:assert/strict";
import { CliError, fail, printCliError, refuse } from "../database/lib/output.js";

test("refuse requires a non-empty next step", () => {
  assert.throws(() => refuse("reason", ""), /Next step is required/);
  assert.throws(() => fail("reason", "  "), /Next step is required/);
});

test("refuse and fail throw a typed error ending in a Next: line", () => {
  assert.throws(() => refuse("Refusing x.", "do y."), (err) => err instanceof CliError && err.kind === "refusal" && err.message === "Refusing x.\nNext: do y.");
  assert.throws(() => fail("X failed.", "Next: do y."), (err) => err.kind === "failure" && err.message === "X failed.\nNext: do y.");
});

test("printCliError prints a CliError's message and sets exit code 1", (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const previous = process.exitCode;
  try {
    printCliError(new CliError("refusal", "Refusing x.", "do y."));
    assert.equal(process.exitCode, 1);
    assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [["Refusing x.\nNext: do y."]]);
  } finally { process.exitCode = previous; }
});

test("printCliError prints only the code of an unexpected error, with a next step", (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const previous = process.exitCode;
  try {
    printCliError(Object.assign(new Error("leak-sentinel@example.com"), { code: "42501", detail: "leak-sentinel" }));
    assert.equal(process.exitCode, 1);
    const text = logged.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
    assert.match(text, /^Database command failed \(42501\)\.\nNext: /);
    assert.doesNotMatch(text, /leak-sentinel/);
  } finally { process.exitCode = previous; }
});
