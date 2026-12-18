"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const workflow = fs.readFileSync(
  path.join(__dirname, "../.github/workflows/auto-merge-enrollment.yml"),
  "utf8"
);

test("auto-merge enrollment is driven by trusted task gates and completed checks", () => {
  assert.match(workflow, /^"on":$/m);
  assert.match(workflow, /issues:\s*\n\s+types: \[edited\]/);
  assert.match(workflow, /workflow_run:/);
  assert.doesNotMatch(workflow, /pull_request_target:/);
  assert.match(workflow, /workflows:\s*\n\s+- Regression tests\s*\n\s+- Agent task graph audit\s*\n\s+- Branch lifecycle audit\s*\n\s+- Deterministic UI quality/);
  assert.match(workflow, /types: \[completed\]/);

  assert.match(workflow, /contents: write/);
  assert.match(workflow, /actions: read/);
  assert.match(workflow, /issues: read/);
  assert.match(workflow, /pull-requests: write/);
  assert.match(workflow, /jobs:\s*\n\s+enroll:\s*\n\s+runs-on: ubuntu-24\.04/);

  assert.match(workflow, /context\.eventName === "issues"/);
  assert.match(workflow, /context\.actor !== owner/);
  assert.match(workflow, /issue\.state === "open"/);
  assert.match(workflow, /context\.eventName === "workflow_run"/);
  assert.match(workflow, /run\.event !== "pull_request"/);
  assert.match(workflow, /run\.conclusion !== "success"/);
  assert.match(workflow, /listPullRequestsAssociatedWithCommit/);

  assert.match(workflow, /integration\?\.status !== "held"/);
  assert.match(workflow, /integration\.eligible !== true/);
  assert.match(workflow, /integration\.mergeGate !== "held"/);
  assert.match(workflow, /integration\.headSha !== expectedHeadSha/);
  assert.match(workflow, /candidateMetadata\?\.integration\?\.pullRequest === pr\.number/);
  assert.match(workflow, /pr\.base\.ref !== "main"/);
  assert.match(workflow, /pr\.head\.sha !== expectedHeadSha/);
  assert.match(workflow, /pr\.draft/);

  assert.match(workflow, /github\.rest\.actions\.listWorkflowRunsForRepo/);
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
