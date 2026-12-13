"use strict";

const path = require("node:path");

const FULL_EXACT = new Set([
  ".github",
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
  "src/cash-reconciliation.ts",
  "js/domain.js",
  "src/backup-controller.ts",
  "js/backup-controller.js",
  "src/transaction-controller.ts",
  "js/transaction-controller.js",
  "scripts/benchmark-backup-format.js",
  "scripts/benchmark-ledger-architecture.js",
  "scripts/benchmark-ledger-indexeddb.js",
  "tests/backup-controller.test.js",
  "tests/backup-format.test.js",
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
const UI_PREFIXES = ["css/", "icons/", "src/view.ts", "src/movement-form.ts", "src/ui-controller.ts", "src/reconciliation-controller.ts"];
const STORAGE_PREFIXES = ["src/storage/", "src/backup/", "src/transactions/"];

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
    const names = typeof entry === "string"
      ? [entry]
      : entry && typeof entry === "object"
        ? [entry.filename, entry.previous_filename].filter(value => value !== undefined && value !== null)
        : [];
    if (names.length === 0 || names.some(name => !safePath(name))) return null;
    paths.push(...names);
  }
  return paths.length ? paths : null;
}

function classifyChangedFiles(changedFiles) {
  const paths = changedPathNames(changedFiles);
  if (!paths) return { scope: "full", reason: "empty, incomplete, or unsafe changed-file list" };

  if (paths.some(file => FULL_EXACT.has(file) || file.startsWith(".github/"))) {
    return { scope: "full", reason: "workflow, manifest, dependency, or classifier contract changed" };
  }

  if (paths.some(file =>
    STORAGE_EXACT.has(file) ||
    STORAGE_PREFIXES.some(prefix => file.startsWith(prefix))
  )) {
    return { scope: "storage", reason: "ledger, backup, or financial-data behavior changed" };
  }

  if (paths.some(file =>
    UI_EXACT.has(file) ||
    UI_PREFIXES.some(prefix => file.startsWith(prefix))
  )) {
    return { scope: "ui", reason: "browser UI, PWA, or rendered-flow behavior changed" };
  }

  if (paths.every(file => DOC_PATTERN.test(file) || file.startsWith("docs/"))) {
    return { scope: "docs", reason: "documentation-only change" };
  }

  return { scope: "full", reason: "unclassified path; fail closed to the full suite" };
}

module.exports = { classifyChangedFiles };
