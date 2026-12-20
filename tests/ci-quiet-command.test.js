"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const runner = path.join(__dirname, "..", "scripts", "ci", "quiet-command.js");

function run(source) {
  return spawnSync(process.execPath, [
    runner,
    process.execPath,
    "-e",
    source
  ], { encoding: "utf8" });
}

test("quiet command reports a compact TAP summary without passing test records", () => {
  const result = run(
    "process.stdout.write('TAP version 13\\n1..2\\nok 1 - first\\nok 2 - second\\n# tests 2\\n# pass 2\\n# fail 0\\n# duration_ms 12\\n')"
  );
  assert.equal(result.status, 0);
  assert.ok(result.stdout.includes("# tests 2"));
  assert.ok(result.stdout.includes("# pass 2"));
  assert.equal(result.stdout.split("\n").some(line => line.startsWith("ok ")), false);
});

test("quiet command preserves failure diagnostics and nonzero exit status", () => {
  const result = run(
    "process.stdout.write('TAP version 13\\n1..2\\n# Subtest: failing group\\nok 1 - passing case\\nnot ok 2 - failing case\\n  ---\\n  error: expected 2 but received 1\\n  stack: Error: mismatch\\n    at fixture.js:4:2\\n  ...\\n# tests 2\\n# pass 1\\n# fail 1\\n'); process.exitCode = 1"
  );
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes("not ok 2 - failing case"));
  assert.ok(result.stderr.includes("expected 2 but received 1"));
  assert.ok(result.stderr.includes("fixture.js:4:2"));
  assert.equal(result.stderr.split("\n").some(line => line.startsWith("ok 1 - passing case")), false);
  assert.ok(result.stderr.includes("# Subtest: failing group"));
});

test("quiet command preserves warnings emitted on stderr when the command succeeds", () => {
  const result = run(
    "process.stderr.write('Warning: optional cache unavailable\\n'); process.stdout.write('TAP version 13\\n1..1\\nok 1 - passing case\\n# tests 1\\n# pass 1\\n# fail 0\\n')"
  );
  assert.equal(result.status, 0);
  assert.ok(result.stderr.includes("Warning: optional cache unavailable"));
  assert.equal(result.stdout.split("\n").some(line => line.startsWith("ok ")), false);
});
