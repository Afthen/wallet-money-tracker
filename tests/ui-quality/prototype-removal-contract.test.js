"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");

test("prototype round capture is absent from the deterministic UI quality workflow", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "ui-quality.yml"), "utf8");
  assert.doesNotMatch(workflow, /Round [123].*screenshot|round-[123]-previews|ui-quality:prototypes/);
  assert.equal(workflow.includes("tests/fixtures/round-"), false);
  assert.ok(workflow.includes("node scripts/ui-quality/markup.js"));
  assert.doesNotMatch(workflow, /playwright|lighthouse/);
  assert.match(workflow, /name: ui-quality-reports-\$\{\{ github\.run_id \}\}/);
});

test("the obsolete prototype command is absent from the package manifest", () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(Object.hasOwn(packageJson.scripts, "ui-quality:prototypes"), false);
  assert.doesNotMatch(packageJson.scripts["ui-quality"], /ui-quality:prototypes/);
});

test("the dedicated contract is registered in the CI source manifest", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-repo.json"), "utf8"));
  assert.equal(manifest.ci.requiredFiles.includes("tests/ui-quality/prototype-removal-contract.test.js"), true);
});
