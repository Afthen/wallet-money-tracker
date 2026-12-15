"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("issue-triggered workspace idempotency cache has the minimum required Actions write permission", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "..", "..", ".github", "workflows", "agent-workspace.yml"), "utf8");
  assert.match(workflow, /^permissions:\n  actions: write\n  contents: read\n  issues: read$/m);
  assert.match(workflow, /github\.actor == github\.repository_owner/);
  assert.match(workflow, /github\.event\.issue\.user\.login == github\.repository_owner/);
  assert.match(workflow, /actions\/cache\/restore@/);
  assert.match(workflow, /actions\/cache\/save@/);
});
