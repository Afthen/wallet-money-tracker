"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyChangedFiles } = require("../scripts/ci-change-scope");

test("documentation-only changes use the fast Node verification path", () => {
  assert.equal(classifyChangedFiles(["README.md", "docs/development.md"]).scope, "docs");
});

test("UI and PWA changes retain generated, type, browser, and Pages verification", () => {
  assert.equal(classifyChangedFiles(["js/app.js", "css/app.css", "tests/browser.e2e.js"]).scope, "ui");
  assert.equal(classifyChangedFiles(["service-worker.js", "manifest.json"]).scope, "ui");
});

test("financial storage and backup changes retain the full correctness and benchmark path", () => {
  assert.equal(classifyChangedFiles(["src/storage.ts", "tests/backup-controller.test.js"]).scope, "storage");
  assert.equal(classifyChangedFiles(["js/domain.js"]).scope, "storage");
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
  assert.equal(classifyChangedFiles([]).scope, "full");
  assert.equal(classifyChangedFiles(null).scope, "full");
  assert.equal(classifyChangedFiles([{}]).scope, "full");
  assert.equal(classifyChangedFiles(["../private.txt"]).scope, "full");
  assert.equal(classifyChangedFiles(["/absolute/path.md"]).scope, "full");
  assert.equal(classifyChangedFiles(["docs\\private.md"]).scope, "full");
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
