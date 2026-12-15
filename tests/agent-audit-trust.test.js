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
    assert.ok(workflow.includes("\n  pull_request:\n"));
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

test("repository-wide audits coalesce duplicate events and isolate immutable caches", () => {
  const taskGraph = fs.readFileSync(path.join(root, ".github/workflows/agent-task-graph.yml"), "utf8");
  const branchLifecycle = fs.readFileSync(path.join(root, ".github/workflows/branch-lifecycle-audit.yml"), "utf8");
  assert.ok(taskGraph.includes("group: agent-task-graph-${{ github.repository }}"));
  assert.ok(branchLifecycle.includes("group: branch-lifecycle-${{ github.repository }}"));
  for (const workflow of [taskGraph, branchLifecycle]) {
    assert.ok(workflow.includes("cancel-in-progress: true"));
    assert.ok(workflow.includes("agent-api-checkpoint-v1-${{ github.run_id }}-${{ github.run_attempt }}"));
  }
  assert.ok(taskGraph.includes("agent-evidence-task-graph-v1-${{ github.run_id }}"));
  assert.ok(taskGraph.includes("agent-evidence-task-graph-v1-"));
  assert.ok(branchLifecycle.includes("agent-evidence-branch-lifecycle-v1-${{ github.run_id }}"));
  assert.ok(branchLifecycle.includes("agent-evidence-branch-lifecycle-v1-"));
});
