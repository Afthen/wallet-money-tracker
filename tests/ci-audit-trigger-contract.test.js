"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("repository audits skip redundant work without widening permissions", () => {
  const taskGraphCore = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "agent-task-graph-core.yml"), "utf8");
  const branchLifecycleCore = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "branch-lifecycle-core.yml"), "utf8");
  const taskGraphCaller = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "agent-task-graph.yml"), "utf8");
  const taskGraphTemplate = fs.readFileSync(path.join(__dirname, "..", ".github", "audit-caller-templates", "agent-task-graph.yml"), "utf8");
  const branchCaller = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "branch-lifecycle-audit.yml"), "utf8");
  const branchTemplate = fs.readFileSync(path.join(__dirname, "..", ".github", "audit-caller-templates", "branch-lifecycle-audit.yml"), "utf8");
  const taskGraphPostCi = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "agent-task-graph-workflow-run.yml"), "utf8");
  const branchLifecyclePostCi = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "branch-lifecycle-workflow-run.yml"), "utf8");
  const newline = String.fromCharCode(10);
  const readOnlyPermissions = ["permissions:", "  contents: read", "  issues: read", "  pull-requests: read", "  actions: read"].join(newline);

  assert.ok(taskGraphCore.includes(["validate:", "    needs: detect_merge", "    if: >-"].join(newline)));
  assert.ok(taskGraphCore.includes("inputs.caller_event_name != 'pull_request'"));
  assert.ok(taskGraphCore.includes("<!-- agent-task:v1 -->"));
  assert.ok(!taskGraphCore.includes("<!-- agent-event:v1 -->"), "event-only comments must not trigger full task-graph capture");
  assert.ok(!taskGraphCore.includes("<!-- agent-event:v2 -->"), "event-only comments must not trigger full task-graph capture");
  assert.ok(branchLifecycleCore.includes(["report:", "    if: inputs.caller_event_name != 'issues'"].join(newline)));
  assert.ok(branchLifecycleCore.includes("inputs.caller_event_name != 'issues'"));
  assert.ok(!branchLifecycleCore.includes("inputs.caller_event_name != 'pull_request'"), "pull-request events must publish an exact-head branch-lifecycle check");
  assert.ok(taskGraphCore.includes("reserve: 200"));
  assert.ok(branchLifecycleCore.includes("reserve: 200"));
  assert.ok(taskGraphCore.includes("failedResponseRemaining"));
  assert.ok(taskGraphCore.includes("rateLimit: error.rateLimit || null"));
  assert.ok(branchLifecycleCore.includes("failedResponseRemaining"));
  assert.ok(branchLifecycleCore.includes("rateLimit: error.rateLimit || null"));

  for (const [name, workflow] of [
    ["task graph core", taskGraphCore],
    ["branch lifecycle core", branchLifecycleCore],
    ["task graph caller", taskGraphCaller],
    ["branch lifecycle caller", branchCaller],
    ["task graph post-CI caller", taskGraphPostCi],
    ["branch lifecycle post-CI caller", branchLifecyclePostCi]
  ]) {
    assert.ok(workflow.includes(readOnlyPermissions), name + " must retain read-only token permissions");
    assert.ok(!workflow.includes("actions: write"), name + " must not request Actions write access");
  }

  assert.match(taskGraphCaller, /^  pull_request:/m);
  assert.match(branchCaller, /^  pull_request:/m);
  assert.equal(taskGraphCaller, taskGraphTemplate, "trusted task-graph caller and template must remain identical");
  assert.equal(branchCaller, branchTemplate, "trusted branch-lifecycle caller and template must remain identical");
});
