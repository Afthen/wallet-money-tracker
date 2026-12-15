"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

test("pull-request audits use trusted default-branch validators without executing PR code", () => {
  const taskGraph = fs.readFileSync(path.join(root, ".github/workflows/agent-task-graph.yml"), "utf8");
  const branchLifecycle = fs.readFileSync(path.join(root, ".github/workflows/branch-lifecycle-audit.yml"), "utf8");
  for (const workflow of [taskGraph, branchLifecycle]) {
    assert.ok(workflow.includes("  pull_request_target:\n"));
    assert.equal(workflow.includes("\n  pull_request:\n"), false);
    assert.ok(workflow.includes("ref: ${{ github.event.repository.default_branch }}"));
    assert.ok(workflow.includes("contents: read"));
    assert.ok(workflow.includes("issues: read"));
    assert.ok(workflow.includes("pull-requests: read"));
  }
  assert.equal(taskGraph.includes("ref: ${{ github.sha }}"), false);
  assert.equal(branchLifecycle.includes("git checkout --detach \"$GITHUB_SHA\""), false);
  assert.equal(branchLifecycle.includes("refs/pull/{0}/merge"), false);
  assert.equal(branchLifecycle.includes("refs/pull/{0}/head"), false);
});
