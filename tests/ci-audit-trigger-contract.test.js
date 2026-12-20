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

  assert.ok(taskGraphCore.includes(["validate:", "    needs: detect_merge", "    if: >-"].join(newline)));
  assert.ok(taskGraphCore.includes("inputs.caller_event_name != 'pull_request'"));
  assert.ok(taskGraphCore.includes("  actions: read"));
  assert.ok(taskGraphCore.split("  validate:" + newline)[1].includes("      actions: write"));
  for (const marker of ["agent-event:v1", "agent-event:v2", "agent-task:v1"]) {
    assert.ok(taskGraphCore.includes("<!-- " + marker + " -->"), marker);
  }
  assert.ok(branchLifecycleCore.includes(["report:", "    if: >-"].join(newline)));
  assert.ok(branchLifecycleCore.includes("inputs.caller_event_name != 'issues'"));
  assert.ok(branchLifecycleCore.includes("inputs.caller_event_name != 'pull_request'"));
  assert.ok(branchLifecycleCore.includes("  actions: read"));
  assert.ok(branchLifecycleCore.split("  report:" + newline)[1].includes("      actions: write"));
  assert.ok(taskGraphCore.includes("failedResponseRemaining"));
  assert.ok(taskGraphCore.includes("rateLimit: error.rateLimit || null"));
  assert.ok(branchLifecycleCore.includes("failedResponseRemaining"));
  assert.ok(branchLifecycleCore.includes("rateLimit: error.rateLimit || null"));

  assert.match(taskGraphCaller, /^  pull_request:/m);
  assert.ok(taskGraphCaller.includes("  actions: read"));
  assert.ok(taskGraphCaller.includes("      actions: read"));
  assert.equal(taskGraphCaller, taskGraphTemplate, "trusted task-graph caller and template must remain identical");
  assert.equal(branchCaller, branchTemplate, "trusted branch-lifecycle caller and template must remain identical");

  const taskGraphPreflightJob = taskGraphPostCi.split("  preflight:" + newline)[1].split("  audit:")[0];
  const branchPreflightJob = branchLifecyclePostCi.split("  preflight:" + newline)[1].split("  audit:")[0];
  const taskGraphAuditJob = taskGraphPostCi.split("  audit:" + newline)[1].split("  mark-complete:")[0];
  const branchAuditJob = branchLifecyclePostCi.split("  audit:" + newline)[1].split("  mark-complete:")[0];
  const taskGraphMarkerJob = taskGraphPostCi.split("  mark-complete:" + newline)[1];
  const branchMarkerJob = branchLifecyclePostCi.split("  mark-complete:" + newline)[1];
  assert.ok(taskGraphPreflightJob.includes("actions: read"));
  assert.ok(branchPreflightJob.includes("actions: read"));
  assert.ok(taskGraphAuditJob.includes("actions: write"));
  assert.ok(branchAuditJob.includes("actions: write"));
  assert.ok(taskGraphMarkerJob.includes("actions: write"));
  assert.ok(branchMarkerJob.includes("actions: write"));
  assert.ok(taskGraphPostCi.includes("  actions: read"));
  assert.ok(branchLifecyclePostCi.includes("  actions: read"));
  assert.doesNotMatch(taskGraphCaller, /actions: write/);
  assert.doesNotMatch(branchCaller, /actions: write/);
  assert.match(branchCaller, /^  pull_request:/m);
});
