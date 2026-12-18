"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const workflow = fs.readFileSync(
  path.join(__dirname, "../.github/workflows/auto-merge-enrollment.yml"),
  "utf8"
);

test("auto-merge enrollment uses trusted completed-check workflow runs", () => {
  assert.match(workflow, /^"on":$/m);
  assert.match(workflow, /workflow_run:/);
  assert.doesNotMatch(workflow, /pull_request_target:/);
  assert.match(workflow, /workflows:\s*\n\s+- Regression tests\s*\n\s+- Agent task graph audit\s*\n\s+- Branch lifecycle audit\s*\n\s+- Deterministic UI quality/);
  assert.match(workflow, /types: \[completed\]/);

  assert.match(workflow, /permissions:\s*\n\s+contents: read\s*\n\s+checks: read\s*\n\s+pull-requests: read/);
  assert.match(workflow, /contents: write/);
  assert.match(workflow, /checks: read/);
  assert.match(workflow, /pull-requests: write/);
  assert.match(workflow, /jobs:\s*\n\s+enroll:\s*\n\s+runs-on: ubuntu-24\.04/);

  assert.match(workflow, /run\.event !== "pull_request"/);
  assert.match(workflow, /run\.conclusion !== "success"/);
  assert.match(workflow, /run\.head_repository\?\.full_name !== fullName/);
  assert.match(workflow, /listPullRequestsAssociatedWithCommit/);
  assert.match(workflow, /pr\.base\.ref === "main"/);
  assert.match(workflow, /pr\.head\.sha === headSha/);
  assert.match(workflow, /pr\.draft === false/);
  assert.match(workflow, /github\.rest\.checks\.listForRef/);
  assert.match(workflow, /"Regression tests"/);
  assert.match(workflow, /"Agent task graph audit"/);
  assert.match(workflow, /"Branch lifecycle audit"/);
  assert.match(workflow, /"Deterministic UI quality"/);
  assert.match(workflow, /pr\.auto_merge/);

  assert.match(workflow, /gh pr merge "\$PR_NUMBER" --repo "\$GH_REPO" --auto/);
  assert.doesNotMatch(workflow, /--admin|--delete-branch|actions\/checkout|downloadArtifact/);
  assert.match(workflow, /concurrency:/);
  assert.match(workflow, /cancel-in-progress: false/);
});
