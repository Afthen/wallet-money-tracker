"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

test("Level 1 workspace completes from task result without a retired commit-intent writer", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/agent-workspace.yml"), "utf8");
  const executor = fs.readFileSync(path.join(root, "scripts/agent-workspace/execute.js"), "utf8");
  assert.doesNotMatch(workflow, /commit-intent|commit-apply/);
  assert.match(workflow, /Create durable per-iteration checkpoint/);
  assert.match(workflow, /Create deterministic artifact integrity manifest/);
  assert.match(workflow, /Independently verify checkpoint and artifact integrity/);
  assert.match(workflow, /Fail the run when validation or execution failed/);
  assert.match(executor, /status: errors\.length \? "failure" : "success"/);
  assert.equal(fs.existsSync(path.join(root, ".github/workflows/agent-commit-apply.yml")), false);
  assert.equal(fs.existsSync(path.join(root, "scripts/agent-workspace/create-commit-intent.js")), false);
});
