"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const workflow = fs.readFileSync(
  path.join(__dirname, "../.github/workflows/auto-merge-enrollment.yml"),
  "utf8"
);

test("auto-merge enrollment starts trusted target jobs and preserves protections", () => {
  assert.match(workflow, /^"on":$/m);
  assert.match(workflow, /pull_request_target:/);
  assert.match(workflow, /types: \[opened, synchronize, reopened, ready_for_review\]/);
  assert.match(workflow, /permissions:\s*\n\s+contents: write\s*\n\s+pull-requests: write/);
  assert.match(workflow, /jobs:\s*\n\s+enroll:\s*\n\s+runs-on: ubuntu-24\.04/);
  assert.doesNotMatch(workflow, /^    if: github\.event\.pull_request\.draft == false$/m);
  assert.match(workflow, /^        if: github\.event\.pull_request\.draft == false$/m);
  assert.match(workflow, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(workflow, /gh pr merge "\$PR_NUMBER" --repo "\$GH_REPO" --auto --squash/);
  assert.doesNotMatch(workflow, /actions\/checkout|--admin|--delete-branch/);
  assert.doesNotMatch(workflow, /^concurrency:/m);
});
