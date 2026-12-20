"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  REQUIRED_CI_WORKFLOWS,
  UI_QUALITY_EXACT_PATHS,
  UI_QUALITY_DIRECTORY_PREFIXES,
  requiresUiQuality,
  selectPostCiAudit
} = require("../scripts/audit-workflow-coalescing.js");

const uiWorkflow = fs.readFileSync(path.resolve(__dirname, "../.github/workflows/ui-quality.yml"), "utf8");
const taskGraphWorkflow = fs.readFileSync(path.resolve(__dirname, "../.github/workflows/agent-task-graph-workflow-run.yml"), "utf8");
const branchLifecycleWorkflow = fs.readFileSync(path.resolve(__dirname, "../.github/workflows/branch-lifecycle-workflow-run.yml"), "utf8");

function fixture({ uiQualityRequired = true, includeUiRun = true } = {}) {
  const headSha = "a".repeat(40);
  const pullRequest = { number: 42, state: "open", head: { sha: headSha } };
  const regression = {
    id: 101, name: "Regression tests", event: "pull_request", head_sha: headSha,
    run_number: 10, run_attempt: 1, status: "completed", conclusion: "success"
  };
  const ui = {
    id: 102, name: "Deterministic UI quality", event: "pull_request", head_sha: headSha,
    run_number: 11, run_attempt: 1, status: "completed", conclusion: "success"
  };
  const sourceRun = { ...regression, pull_requests: [{ number: 42 }] };
  return {
    sourceRun,
    pullRequest,
    workflowRuns: includeUiRun ? [regression, ui] : [regression],
    uiQualityRequired
  };
}

test("UI-quality matcher mirrors the workflow's path-scoped contract", () => {
  for (const filename of UI_QUALITY_EXACT_PATHS) {
    assert.ok(uiWorkflow.includes("- '" + filename + "'"), "workflow path missing: " + filename);
  }
  for (const prefix of UI_QUALITY_DIRECTORY_PREFIXES) {
    assert.ok(uiWorkflow.includes("- '" + prefix + "**'"), "workflow directory path missing: " + prefix);
  }
});

test("both workflow-run audit preflights use the shared exact-file path-aware gate", () => {
  for (const workflow of [taskGraphWorkflow, branchLifecycleWorkflow]) {
    assert.match(workflow, /require\('\.\/scripts\/audit-workflow-coalescing\.js'\)/);
    assert.match(workflow, /github\.paginate\(github\.rest\.pulls\.listFiles/);
    assert.match(workflow, /requiresUiQuality\(changedFiles\.map\(file => file\.filename\)\)/);
    assert.match(workflow, /workflowRuns: response\.data\.workflow_runs, uiQualityRequired/);
    assert.match(workflow, /pr\.data\.head\?\.sha !== sourceRun\.head_sha/);
  }
});

test("UI-quality matcher recognizes UI files and ignores unrelated workflow/product files", () => {
  assert.equal(requiresUiQuality([
    "src/reconciliation-controller.ts",
    "css/app.css",
    "tests/ui-quality/visual-baseline.json"
  ]), true);
  assert.equal(requiresUiQuality([
    ".github/workflows/deploy-pages.yml",
    "scripts/pages-release-decision.js",
    "tests/deploy-pages-workflow.test.js",
    "scripts/audit-workflow-coalescing.js"
  ]), false);
  assert.equal(requiresUiQuality([{ filename: "index.html" }]), true);
});

test("non-UI PR can run post-CI audits with Regression success and no UI-quality run", () => {
  const input = fixture({ uiQualityRequired: false, includeUiRun: false });
  const decision = selectPostCiAudit(input);
  assert.deepEqual(decision, {
    shouldRun: true,
    reason: "latest-open-pr-head-has-successful-regression-run"
  });
});

test("UI-relevant PR still requires both successful exact-head CI runs", () => {
  const input = fixture({ uiQualityRequired: true, includeUiRun: false });
  assert.equal(selectPostCiAudit(input).shouldRun, false);
  input.workflowRuns.push({
    id: 102, name: "Deterministic UI quality", event: "pull_request",
    head_sha: input.sourceRun.head_sha, run_number: 11, run_attempt: 1,
    status: "completed", conclusion: "success"
  });
  assert.equal(selectPostCiAudit(input).shouldRun, true);
});

test("non-required UI workflow completion does not independently trigger a non-UI audit", () => {
  const input = fixture({ uiQualityRequired: false });
  input.sourceRun = { ...input.workflowRuns[1], pull_requests: [{ number: 42 }] };
  assert.deepEqual(selectPostCiAudit(input), {
    shouldRun: false,
    reason: "source-workflow-is-not-required-for-this-pr"
  });
});

test("failed required Regression and stale PR heads remain rejected", () => {
  const failed = fixture({ uiQualityRequired: false, includeUiRun: false });
  failed.workflowRuns[0] = { ...failed.workflowRuns[0], conclusion: "failure" };
  assert.equal(selectPostCiAudit(failed).shouldRun, false);

  const stale = fixture({ uiQualityRequired: false, includeUiRun: false });
  stale.pullRequest.head.sha = "b".repeat(40);
  assert.deepEqual(selectPostCiAudit(stale), {
    shouldRun: false,
    reason: "source-head-is-stale"
  });
});

test("default selection remains conservative and requires both workflows", () => {
  const input = fixture({ includeUiRun: false });
  delete input.uiQualityRequired;
  assert.equal(REQUIRED_CI_WORKFLOWS.length, 2);
  assert.equal(selectPostCiAudit(input).shouldRun, false);
});
