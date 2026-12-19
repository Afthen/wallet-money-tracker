"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  classifyChangedFiles,
  resolveChangedFiles,
  verificationPlan
} = require("../scripts/ci-change-scope");

test("documentation-only changes use the fast Node verification path", () => {
  assert.equal(classifyChangedFiles(["README.md", "docs/development.md"]).scope, "docs");
});

test("UI and PWA changes retain generated, type, browser, and Pages verification", () => {
  assert.equal(classifyChangedFiles(["js/app.js", "css/app.css", "tests/browser.e2e.js"]).scope, "ui");
  assert.equal(classifyChangedFiles(["service-worker.js", "manifest.json"]).scope, "ui");
});

test("financial storage changes retain the full correctness and benchmark path", () => {
  assert.equal(classifyChangedFiles(["src/storage.ts", "tests/data-validation.test.js"]).scope, "storage");
  assert.equal(classifyChangedFiles(["js/domain.js"]).scope, "storage");
});

test("governance-only changes use the targeted governance verification path", () => {
  assert.equal(classifyChangedFiles([".github/workflows/agent-workspace.yml", "scripts/agent-workspace/checkpoint.js"]).scope, "governance");
  assert.equal(classifyChangedFiles(["tests/agent-task-graph.test.js", "docs/governance.md"]).scope, "governance");
  assert.deepEqual(verificationPlan("governance"), { scope: "governance", generated: false, typecheck: false, browser: false, pages: false, benchmarks: false });
});

test("workflow, manifest, dependency, and classifier changes always run the full suite", () => {
  for (const file of [
    ".github/workflows/test.yml",
    "agent-repo.json",
    "package.json",
    "package-lock.json",
    "scripts/ci-change-scope.js",
    "tests/ci-change-scope.test.js"
  ]) {
    assert.equal(classifyChangedFiles([file]).scope, "full", file);
  }
});

test("unknown paths fail closed to the full suite", () => {
  assert.equal(classifyChangedFiles(["scripts/unclassified-maintenance.js"]).scope, "full");
  assert.equal(classifyChangedFiles(["tests/unclassified.test.js"]).scope, "full");
});

test("empty and malformed change lists fail closed", () => {
  for (const value of [[], null, [{}], [{ previous_filename: "README.md" }], ["../private.txt"], ["/absolute/path.md"], ["docs\\\\private.md"]]) {
    assert.equal(classifyChangedFiles(value).scope, "full");
  }
});

test("renamed files classify both the old and new paths", () => {
  assert.equal(classifyChangedFiles([
    { filename: "README.md", previous_filename: "docs/old-readme.md", status: "renamed" }
  ]).scope, "docs");
  assert.equal(classifyChangedFiles([
    { filename: "README.md", previous_filename: "js/app.js", status: "renamed" }
  ]).scope, "ui");
  assert.equal(classifyChangedFiles([
    { filename: "src/storage.ts", previous_filename: "README.md", status: "renamed" }
  ]).scope, "storage");
});

test("mixed changes select the most comprehensive required verification", () => {
  assert.equal(classifyChangedFiles(["README.md", "js/app.js"]).scope, "ui");
  assert.equal(classifyChangedFiles(["js/app.js", "src/storage.ts"]).scope, "storage");
  assert.equal(classifyChangedFiles(["src/storage.ts", ".github/workflows/test.yml"]).scope, "full");
});

test("pull-request classification requires a complete paginated file list", () => {
  const files = [{ filename: "README.md" }, { filename: "docs/guide.md" }];
  assert.deepEqual(resolveChangedFiles({
    eventName: "pull_request",
    pullRequestFiles: files,
    pullRequestChangedCount: 2
  }), { files, reason: "complete pull-request changed-file list" });
  assert.equal(resolveChangedFiles({
    eventName: "pull_request",
    pullRequestFiles: files,
    pullRequestChangedCount: 3
  }).files, null);
  assert.equal(resolveChangedFiles({
    eventName: "pull_request",
    pullRequestFiles: [],
    pullRequestChangedCount: 0
  }).files, null);
});

test("push classification requires a complete, non-initial commit comparison", () => {
  const files = [{ filename: "README.md" }];
  assert.deepEqual(resolveChangedFiles({
    eventName: "push",
    beforeSha: "1".repeat(40),
    pushFiles: files,
    pushComparisonComplete: true
  }), { files, reason: "complete push comparison" });
  assert.deepEqual(resolveChangedFiles({
    eventName: "push",
    isDefaultBranch: true,
    beforeSha: "1".repeat(40),
    pushFiles: files,
    pushComparisonComplete: true
  }), { files: null, reason: "default-branch pushes always require the full suite" });
  assert.equal(resolveChangedFiles({
    eventName: "push",
    beforeSha: "0".repeat(40),
    pushFiles: files,
    pushComparisonComplete: true
  }).files, null);
  assert.equal(resolveChangedFiles({
    eventName: "push",
    beforeSha: "1".repeat(40),
    pushFiles: Array.from({ length: 300 }, (_, index) => ({ filename: "docs/" + index + ".md" })),
    pushComparisonComplete: true
  }).files, null);
  assert.equal(resolveChangedFiles({
    eventName: "push",
    beforeSha: "1".repeat(40),
    pushFiles: files,
    pushComparisonComplete: false
  }).files, null);
});

test("accepts SHA-256 object IDs for push comparisons", () => {
  const files = [{ filename: "README.md" }];
  assert.deepEqual(resolveChangedFiles({
    eventName: "push",
    beforeSha: "a".repeat(64),
    pushFiles: files,
    pushComparisonComplete: true
  }), { files, reason: "complete push comparison" });
  assert.equal(resolveChangedFiles({
    eventName: "push",
    beforeSha: "0".repeat(64),
    pushFiles: files,
    pushComparisonComplete: true
  }).files, null);
});

test("manual dispatch and unknown events fail closed", () => {
  for (const eventName of ["workflow_dispatch", "schedule", "issues", "unknown"]) {
    assert.equal(resolveChangedFiles({ eventName, pullRequestFiles: [{ filename: "README.md" }] }).files, null);
  }
});

test("docs-only plan skips Chromium, browser E2E, benchmarks, and Pages while keeping fast checks", () => {
  assert.deepEqual(verificationPlan("docs"), {
    scope: "docs",
    generated: false,
    typecheck: false,
    browser: false,
    pages: false,
    benchmarks: false
  });
});

test("UI and storage plans preserve their required verification", () => {
  assert.deepEqual(verificationPlan("ui"), {
    scope: "ui",
    generated: true,
    typecheck: true,
    browser: true,
    pages: true,
    benchmarks: false
  });
  assert.deepEqual(verificationPlan("storage"), {
    scope: "storage",
    generated: true,
    typecheck: true,
    browser: true,
    pages: true,
    benchmarks: true
  });
  assert.equal(verificationPlan("full").benchmarks, true);
  assert.equal(verificationPlan("unexpected").scope, "full");
});

test("lockfile-keyed npm caching is configured after exact SHA-256 source checkout", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  const checkout = workflow.indexOf("- name: Check out exact triggering source");
  const nodeSetup = workflow.indexOf("- name: Set up Node.js");
  assert.ok(checkout >= 0 && checkout < nodeSetup);
  assert.ok(workflow.includes("git config --global init.defaultObjectFormat sha256"));
  assert.ok(workflow.includes("cache-dependency-path: package-lock.json"));
  assert.doesNotMatch(workflow, /Retrieve source at the triggering commit/);
});

test("docs-only workflow plan keeps required fast checks and skips browser, benchmarks, and Pages", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  const regression = workflow.match(/      - name: Run regression suite\n([\s\S]*?)(?=\n      - name:|$)/);
  assert.ok(regression, "required regression step must exist");
  assert.match(regression[1], /if: steps\.classify\.outputs\.scope != .governance./, "full regression suite is skipped for governance-only changes");
  assert.match(workflow, /- name: Run browser end-to-end test\n        if: steps\.classify\.outputs\.browser == 'true'/);
  assert.doesNotMatch(workflow, /Benchmark compact backup formats|benchmark-backup-format/);
  assert.match(workflow, /- name: Build and validate the Pages artifact\n        if: steps\.classify\.outputs\.pages == 'true'/);
});

test("browser E2E runs before expensive ledger benchmarks", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  const browser = workflow.indexOf("- name: Run browser end-to-end test");
  const canonicalBenchmark = workflow.indexOf("- name: Benchmark canonical ledger representations");
  const indexedDbBenchmark = workflow.indexOf("- name: Benchmark browser IndexedDB candidates");
  assert.ok(browser >= 0 && canonicalBenchmark >= 0 && indexedDbBenchmark >= 0);
  assert.ok(browser < canonicalBenchmark, "browser E2E must run before the canonical ledger benchmark");
  assert.ok(browser < indexedDbBenchmark, "browser E2E must run before the browser IndexedDB benchmark");
});
