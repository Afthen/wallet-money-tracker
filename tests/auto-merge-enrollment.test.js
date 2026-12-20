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
  assert.match(workflow, /github\.rest\.pulls\.listFiles/);
  assert.match(workflow, /requiresUiQuality\(changedFiles\.map\(file => file\.filename\)\)/);
  assert.match(workflow, /const requiredChecks = required\.filter/);
  assert.match(workflow, /!requiredChecks\.includes\(workflowRun\.name\)/);
  assert.match(workflow, /const pending = requiredChecks\.filter/);
  assert.match(workflow, /"Regression tests"/);
  assert.match(workflow, /"Agent task graph audit"/);
  assert.match(workflow, /"Branch lifecycle audit"/);
  assert.match(workflow, /"Deterministic UI quality"/);
  assert.match(workflow, /pr\.auto_merge/);

  assert.match(workflow, /gh pr merge "\$PR_NUMBER" --repo "\$GH_REPO" --auto/);
  assert.doesNotMatch(workflow, /--admin|--delete-branch|downloadArtifact/);
  assert.match(workflow, /concurrency:/);
  assert.match(workflow, /cancel-in-progress: false/);
});

const {
  renderEventMetadata,
  parseEventMetadata,
  toCommitTrailers
} = require("../scripts/agent-event-metadata");

test("auto-merge enrollment derives merge trailers from the PR's source event metadata", () => {
  const event = {
    taskId: "issue-593",
    executionId: "exec-schema-v3-merge-remediation-593",
    eventId: "evt-pr-schema-v3-merge-remediation-594",
    runId: null
  };
  const body = renderEventMetadata(event);
  const parsed = parseEventMetadata(body);
  assert.deepEqual(parsed, { schemaVersion: 3, ...event });
  assert.equal(
    toCommitTrailers(parsed),
    [
      "Task-Id: issue-593",
      "Execution-Id: exec-schema-v3-merge-remediation-593",
      "Event-Id: evt-pr-schema-v3-merge-remediation-594"
    ].join("\n")
  );
  assert.doesNotMatch(toCommitTrailers(parsed), /Occurred-At|occurredAt/);
});

test("auto-merge workflow passes exact source event trailers to GitHub CLI", () => {
  assert.ok(workflow.includes("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"));
  assert.ok(workflow.includes("ref: main"));
  assert.ok(workflow.includes("persist-credentials: false"));
  assert.ok(workflow.includes("parseEventMetadata, toCommitTrailers"));
  assert.ok(workflow.includes("commitTrailers = toCommitTrailers(eventMetadata)"));
  assert.ok(workflow.includes('--auto --merge --subject "$COMMIT_SUBJECT" --body "$COMMIT_BODY"'));
  assert.ok(workflow.includes("has no valid source event metadata for merge trailers"));
});
