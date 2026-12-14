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
  assert.match(workflow, /name: ui-quality-reports-\$\{\{ github\.run_id \}\}/);
});

test("the aggregate UI quality pipeline does not invoke prototype capture", () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.doesNotMatch(packageJson.scripts["ui-quality"], /ui-quality:prototypes/);
});

test("the dedicated contract is registered in the CI source manifest", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-repo.json"), "utf8"));
  assert.equal(manifest.ci.requiredFiles.includes("tests/ui-quality/prototype-removal-contract.test.js"), true);
});

test("obsolete prototype runner command and CI source registration are absent", () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-repo.json"), "utf8"));
  assert.equal(packageJson.scripts["ui-quality:prototypes"], undefined);
  assert.equal(manifest.ci.requiredFiles.includes("scripts/ui-quality/prototypes.js"), false);
  const qualityContract = fs.readFileSync(path.join(root, "tests/ui-quality/quality-contract.test.js"), "utf8");
  assert.doesNotMatch(qualityContract, /ui-quality:prototypes|scripts\/ui-quality\/prototypes\.js/);
});
