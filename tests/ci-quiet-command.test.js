"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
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

test("quiet command suppresses all successful output, including TAP summaries", () => {
  const result = run(
    "process.stdout.write('TAP version 13\\n1..2\\nok 1 - first\\nok 2 - second\\n# tests 2\\n# pass 2\\n# fail 0\\n# duration_ms 12\\n')"
  );
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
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

test("quiet command suppresses routine stderr when the command succeeds", () => {
  const result = run(
    "process.stderr.write('Warning: optional cache unavailable\\n'); process.stdout.write('TAP version 13\\n1..1\\nok 1 - passing case\\n# tests 1\\n# pass 1\\n# fail 0\\n')"
  );
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});

test("quiet CI runner suppresses all successful output and preserves failure diagnostics", () => {
  const runner = path.join(__dirname, "..", "scripts", "ci", "quiet-command.js");
  const success = spawnSync(process.execPath, [runner, process.execPath, "-e", "process.stdout.write('routine ok\\n'); process.stderr.write('routine warning\\n');"], { encoding: "utf8" });
  assert.equal(success.status, 0);
  assert.equal(success.stdout, "");
  assert.equal(success.stderr, "");

  const failure = spawnSync(process.execPath, [runner, process.execPath, "-e", "process.stdout.write('expected failure detail\\n'); process.stderr.write('underlying diagnostic\\n'); process.exit(7);"], { encoding: "utf8" });
  assert.equal(failure.status, 7);
  assert.match(failure.stderr, /expected failure detail/);
  assert.match(failure.stderr, /underlying diagnostic/);
});

test("regression and UI quality workflows consistently use failure-only command output", () => {
  const regression = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  const uiQuality = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "ui-quality.yml"), "utf8");
  for (const command of ["npm ci", "npm run validate:agent", "npm run test:e2e", "node tests/reconciliation-storage.e2e.js"]) {
    assert.ok(regression.includes("scripts/ci/quiet-command.js " + command), command);
  }
  for (const command of ["npm ci", "npm install --no-save --package-lock=false --ignore-scripts html-validate@11.30.0 stylelint@18.2.0", "node scripts/ui-quality/markup.js"]) {
    assert.ok(uiQuality.includes("scripts/ci/quiet-command.js " + command), command);
  }
  assert.doesNotMatch(uiQuality, /playwright|lighthouse/);
});
