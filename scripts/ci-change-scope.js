"use strict";

const path = require("node:path");

const FULL_EXACT = new Set([
  "AGENTS.md",
  "AGENTS.index.json",
  "CORE_RULES.md",
  "agent-repo.json",
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  ".npmrc",
  "scripts/ci-change-scope.js",
  "tests/ci-change-scope.test.js"
]);

const STORAGE_EXACT = new Set([
  "src/storage.ts",
  "js/storage.js",
  "src/domain.ts",
  "js/domain.js",
  "src/transaction-controller.ts",
  "js/transaction-controller.js",
  "scripts/benchmark-ledger-architecture.js",
  "scripts/benchmark-ledger-indexeddb.js",
  "tests/data-validation.test.js",
  "tests/transaction-controller.test.js",
  "tests/ledger-architecture-benchmark.test.js"
]);

const UI_EXACT = new Set([
  "index.html",
  "manifest.json",
  "service-worker.js",
  "js/app.js",
  "js/view.js",
  "js/movement-form.js",
  "js/ui-controller.js",
  "js/reconciliation-controller.js",
  "tests/browser.e2e.js",
  "tests/movement-form.test.js",
  "tests/view-rendering.test.js",
  "tests/ux-benchmark.test.js"
]);

const DOC_PATTERN = /\.(?:md|mdx|rst|adoc|txt)$/i;
const GOVERNANCE_PREFIXES = [".github/workflows/agent-", ".github/workflows/branch-lifecycle", ".github/workflows/auto-merge", "scripts/agent-", "scripts/branch-lifecycle", "scripts/validate-agent", "schemas/agent-", "tests/agent-", "tests/branch-lifecycle"];
const UI_PREFIXES = ["css/", "icons/", "src/view.ts", "src/movement-form.ts", "src/ui-controller.ts", "src/reconciliation-controller.ts"];
const STORAGE_PREFIXES = ["src/storage/", "src/transactions/"];
const MAX_COMPARE_FILES = 300;

function safePath(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    !value.startsWith("/") &&
    !value.includes("\\") &&
    !value.split("/").some(segment => !segment || segment === "." || segment === "..") &&
    path.posix.normalize(value) === value;
}

function changedPathNames(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) return null;
  const paths = [];
  for (const entry of changedFiles) {
    let names;
    if (typeof entry === "string") {
      names = [entry];
    } else if (entry && typeof entry === "object" &&
        typeof entry.filename === "string" && entry.filename.length > 0) {
      names = [entry.filename];
      if (entry.previous_filename !== undefined && entry.previous_filename !== null) {
        if (typeof entry.previous_filename !== "string" || entry.previous_filename.length === 0) return null;
        names.push(entry.previous_filename);
      }
    } else {
      return null;
    }
    if (names.some(name => !safePath(name))) return null;
    paths.push(...names);
  }
  return paths.length ? paths : null;
}

function resolveChangedFiles(options = {}) {
  const eventName = options.eventName;
  if (eventName === "pull_request") {
    const files = options.pullRequestFiles;
    const expected = options.pullRequestChangedCount;
    if (!Array.isArray(files) || !Number.isInteger(expected) || expected < 1 || files.length !== expected) {
      return { files: null, reason: "pull-request changed-file list is empty or incomplete" };
    }
    return { files, reason: "complete pull-request changed-file list" };
  }
  if (eventName === "push") {
    if (options.isDefaultBranch === true) {
      return { files: null, reason: "default-branch pushes always require the full suite" };
    }
    const before = options.beforeSha;
    const files = options.pushFiles;
    if (typeof before !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(before) || /^0+$/.test(before)) {
      return { files: null, reason: "push has no valid prior commit; full suite required" };
    }
    if (!Array.isArray(files) || files.length === 0 || files.length >= MAX_COMPARE_FILES ||
        options.pushComparisonComplete !== true) {
      return { files: null, reason: "push comparison is empty, truncated, or incomplete" };
    }
    return { files, reason: "complete push comparison" };
  }
  return { files: null, reason: "event is not a pull request or push; full suite required" };
}

function classifyChangedFiles(changedFiles) {
  const paths = changedPathNames(changedFiles);
  if (!paths) return { scope: "full", reason: "empty, incomplete, or unsafe changed-file list" };

  if (paths.some(file => FULL_EXACT.has(file) || file === ".github/workflows/test.yml" || file === ".github/workflows/ui-quality.yml")) {
    return { scope: "full", reason: "workflow, manifest, dependency, or classifier contract changed" };
  }

  if (paths.some(file =>
    STORAGE_EXACT.has(file) ||
    STORAGE_PREFIXES.some(prefix => file.startsWith(prefix))
  )) {
    return { scope: "storage", reason: "ledger or financial-data behavior changed" };
  }

  if (paths.some(file =>
    UI_EXACT.has(file) ||
    UI_PREFIXES.some(prefix => file.startsWith(prefix))
  )) {
    return { scope: "ui", reason: "browser UI, PWA, or rendered-flow behavior changed" };
  }

  if (paths.some(file => GOVERNANCE_PREFIXES.some(prefix => file.startsWith(prefix))) &&
      paths.every(file => GOVERNANCE_PREFIXES.some(prefix => file.startsWith(prefix)) || DOC_PATTERN.test(file) || file.startsWith("docs/"))) {
    return { scope: "governance", reason: "agent orchestration, repository governance, or governance documentation changed" };
  }

  if (paths.every(file => DOC_PATTERN.test(file) || file.startsWith("docs/"))) {
    return { scope: "docs", reason: "documentation-only change" };
  }

  return { scope: "full", reason: "unclassified path; fail closed to the full suite" };
}

function verificationPlan(scope) {
  const selected = ["docs", "governance", "ui", "storage", "full"].includes(scope) ? scope : "full";
  const browser = selected !== "docs" && selected !== "governance";
  const benchmarks = selected === "storage" || selected === "full";
  return {
    generated: browser,
    typecheck: browser,
    browser,
    pages: browser,
    benchmarks,
    scope: selected
  };
}

module.exports = { classifyChangedFiles, resolveChangedFiles, verificationPlan };
