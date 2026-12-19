"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-repo.json"), "utf8"));

test("deterministic UI quality is required by the serialized main merge gate", () => {
  const queue = JSON.parse(fs.readFileSync(path.join(root, "agent-merge-queue.json"), "utf8"));
  assert.ok(queue.requiredChecks.includes("Deterministic UI quality"));
});

test("UI quality commands are declared in the package manifest", () => {
  for (const key of ["ui-quality:install", "ui-quality:markup", "ui-quality:accessibility", "ui-quality:geometry", "ui-quality:visual", "ui-quality:lighthouse"]) {
    assert.equal(typeof packageJson.scripts[key], "string", key);
  }
});

test("UI quality sources are registered in the agent CI source manifest", () => {
  const required = new Set(manifest.ci.requiredFiles);
  for (const file of [
    ".github/workflows/ui-quality.yml",
    ".htmlvalidate.json",
    ".stylelintrc.json",
    "scripts/ui-quality/install-tools.js",
    "scripts/ui-quality/markup.js",
    "scripts/ui-quality/accessibility.js",
    "scripts/ui-quality/geometry.js",
    "scripts/ui-quality/visual.js",
    "scripts/ui-quality/lighthouse.js",
    "tests/ui-quality/quality-contract.test.js",
    "tests/ui-quality/lighthouse-budgets.json",
    "tests/ui-quality/visual-baseline.json",
    "agent-merge-queue.json"
  ]) assert.ok(required.has(file), file);
});

test("UI quality triggers only for files that can change the rendered interface", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "ui-quality.yml"), "utf8");
  const pullRequestStart = workflow.indexOf("  pull_request:");
  const pushStart = workflow.indexOf("  push:", pullRequestStart + 1);
  const dispatchStart = workflow.indexOf("  workflow_dispatch:", pushStart + 1);
  const pullRequest = pullRequestStart >= 0 && pushStart > pullRequestStart
    ? workflow.slice(pullRequestStart, pushStart)
    : "";
  const push = pushStart >= 0 && dispatchStart > pushStart
    ? workflow.slice(pushStart, dispatchStart)
    : "";
  const expected = [
    "'index.html'", "'css/**'", "'js/app.js'", "'js/view.js'", "'js/movement-form.js'",
    "'src/app.ts'", "'src/view.ts'", "'src/movement-form.ts'", "'icons/**'",
    "'manifest.json'", "'scripts/ui-quality/**'", "'tests/ui-quality/**'",
    "'.github/workflows/ui-quality.yml'", "'package.json'", "'package-lock.json'"
  ];
  for (const [name, paths] of [["pull_request", pullRequest], ["push", push]]) {
    assert.ok(paths, name + " path filter exists");
    for (const file of expected) assert.ok(paths.includes(file), name + " includes " + file);
    for (const broad of ["'js/**'", "'src/**'", "'tests/**'"]) {
      assert.ok(!paths.includes(broad), name + " excludes " + broad);
    }
  }
  for (const controllerOnly of ["src/history-navigation-controller.ts", "js/history-navigation-controller.js", "src/ledger-query-controller.ts", "js/ledger-query-controller.js"]) {
    assert.ok(!expected.includes(controllerOnly));
  }
});

test("Lighthouse budgets are enforced from the canonical-main simulated-mobile baseline", () => {
  const budgets = JSON.parse(fs.readFileSync(path.join(__dirname, "lighthouse-budgets.json"), "utf8"));
  const lighthouse = fs.readFileSync(path.join(root, "scripts", "ui-quality", "lighthouse.js"), "utf8");
  assert.equal(budgets.status, "enforced");
  assert.equal(budgets.runs, 3);
  assert.equal(budgets.baseline.commit, "8aaf9a10e263ec373e047cafa69ec9e5ed52a59403287157577f19ee755f9a06");
  assert.equal(budgets.baseline.runId, 50485819434);
  assert.equal(budgets.baseline.artifactId, 17308552759);
  assert.equal(budgets.baseline.environment.throttlingMethod, "simulate");
  assert.equal(budgets.baseline.runs.length, 3);
  assert.equal(budgets.baseline.median.performance, 0.99);
  assert.equal(budgets.baseline.median.lcpMs, 2122.5822500000004);
  assert.equal(budgets.thresholds.performance.min, 0.95);
  assert.equal(budgets.thresholds.accessibility.min, 0.98);
  assert.equal(budgets.thresholds.bestPractices.min, 0.98);
  assert.equal(budgets.thresholds.lcpMs.max, 2400);
  assert.equal(budgets.thresholds.cls.max, 0.02);
  assert.equal(budgets.thresholds.tbtMs.max, 150);
  assert.equal(budgets.thresholds.fcpMs.max, 1100);
  assert.equal(budgets.thresholds.transferBytes.max, 230000);
  assert.equal(budgets.baseline.median.transferBytes, 206775);
  assert.match(lighthouse, /throttlingMethod: "simulate"/);
  assert.doesNotMatch(lighthouse, /throttlingMethod: "provided"/);
});

test("visual baselines are only updated by an explicit manual workflow dispatch", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "ui-quality.yml"), "utf8");
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /update_visual_baselines:/);
  assert.match(workflow, /UPDATE_UI_BASELINES:\s*\$\{\{\s*github\.event\.inputs\.update_visual_baselines == 'true' && '1' \|\| '0'\s*\}\}/);
  assert.doesNotMatch(workflow, /UPDATE_UI_BASELINES:\s*'1'/);
});

test("visual regression baseline is pinned and complete", () => {
  const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, "visual-baseline.json"), "utf8"));
  assert.equal(baseline.schemaVersion, 1);
  assert.equal(baseline.environment.runner, "ubuntu-24.04");
  assert.equal(baseline.environment.browser, "Playwright Chromium 1.58.0");
  assert.equal(Object.keys(baseline.screenshots).length, 29);
  for (const [key, shot] of Object.entries(baseline.screenshots)) {
    assert.match(key, /@(phone-360|phone-390|desktop-1440)$/);
    assert.equal(shot.width > 0 && shot.height > 0, true);
    assert.match(shot.pixelSha256, /^[a-f0-9]{64}$/);
  }
});
