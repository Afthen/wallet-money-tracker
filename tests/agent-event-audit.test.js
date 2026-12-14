"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateAgentEventSnapshot,
  parseCommitTrailers
} = require("../scripts/agent-event-audit");
const { renderEventMetadata } = require("../scripts/agent-event-metadata");

const EFFECTIVE_AT = "2026-12-14T14:24:32Z";
const ACTIVATION_HEAD = "a".repeat(64);
const PR_HEAD = "b".repeat(64);
const MERGE_SHA = "c".repeat(64);

function eventBlock(overrides = {}) {
  const metadata = {
    taskId: "task-381",
    executionId: "exec-381",
    eventId: "evt-381",
    occurredAt: "2026-12-14T14:30:00Z",
    runId: null,
    ...overrides
  };
  return renderEventMetadata(metadata);
}

function taskBlock(runId = 123, headSha = PR_HEAD) {
  const value = {
    schemaVersion: 1,
    issue: 381,
    parent: 376,
    children: [],
    dependencies: [],
    writeSet: ["src/example.js"],
    readiness: "active",
    blockers: [],
    integration: {
      pullRequest: 381,
      checks: [{ name: "Regression tests", headSha, conclusion: "success", runId }]
    }
  };
  return "<!-- agent-task:v1 -->\n```json\n" + JSON.stringify(value, null, 2) + "\n```\n<!-- /agent-task:v1 -->";
}

function baseSnapshot(overrides = {}) {
  const createdAt = "2026-12-14T14:30:00Z";
  const metadata = {
    taskId: "task-381",
    executionId: "exec-381",
    eventId: "evt-381",
    occurredAt: createdAt,
    runId: null,
    recordedAt: "2026-12-14T14:30:01Z"
  };
  const issue = {
    number: 381,
    title: "Durable event metadata",
    state: "open",
    createdAt,
    updatedAt: "2026-12-14T14:30:01Z",
    authorLogin: "owner",
    body: "<!-- authored-by:assistant -->\n" + eventBlock(metadata) + "\n" + taskBlock()
  };
  const activation = {
    number: 380,
    title: "Canonical M-11 snapshot",
    state: "closed",
    createdAt: "2026-12-14T14:00:54Z",
    updatedAt: EFFECTIVE_AT,
    authorLogin: "owner",
    body: "<!-- authored-by:assistant -->",
    headSha: ACTIVATION_HEAD,
    mergedAt: EFFECTIVE_AT,
    mergeCommitSha: "d".repeat(64),
    mergeCommit: { sha: "d".repeat(64), committedAt: "2026-12-14T14:24:31Z", message: "activation snapshot merge" },
    commits: [{
      sha: ACTIVATION_HEAD,
      message: "snapshot commit",
      committedAt: "2026-12-14T14:20:00Z",
      authoredAt: "2026-12-14T14:20:00Z",
      parentShas: []
    }]
  };
  const pr = {
    number: 381,
    title: "Durable event metadata",
    state: "open",
    createdAt,
    updatedAt: createdAt,
    authorLogin: "owner",
    body: "<!-- authored-by:assistant -->\n" + eventBlock({ ...metadata, eventId: "evt-pr-381" }),
    headSha: PR_HEAD,
    mergedAt: null,
    mergeCommitSha: null,
    mergeCommit: null,
    commits: [{
      sha: PR_HEAD,
      message: "implementation commit without trailers; correlated by PR",
      committedAt: "2026-12-14T14:31:00Z",
      authoredAt: "2026-12-14T14:30:30Z",
      authorLogin: "owner",
      committerLogin: "owner",
      parentShas: [ACTIVATION_HEAD]
    }]
  };
  const run = {
    id: 123,
    name: "Regression tests",
    event: "pull_request",
    headSha: PR_HEAD,
    status: "completed",
    conclusion: "success",
    createdAt: "2026-12-14T14:31:30Z",
    updatedAt: "2026-12-14T14:32:00Z",
    runAttempt: 1,
    workflowId: 1,
    actorLogin: "owner",
    triggeringActorLogin: "owner",
    pullRequests: [381]
  };
  return {
    repositoryFullName: "owner/repo",
    defaultBranch: "main",
    targetBranchSha: PR_HEAD,
    issues: [issue],
    pullRequests: [activation, pr],
    workflowRuns: [run],
    ...overrides
  };
}

test("accepts source-native issue/PR events, intermediate commits, and correlated workflow runs", () => {
  const result = validateAgentEventSnapshot(baseSnapshot());
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.effectiveAt, EFFECTIVE_AT);
  assert.equal(result.issuesChecked, 1);
  assert.equal(result.pullRequestsChecked, 1);
  assert.equal(result.commitsChecked, 1);
  assert.equal(result.workflowChecksChecked, 1);
  assert.equal(result.workflowRunsChecked, 1);
});

test("does not retroactively require event metadata for pre-activation records", () => {
  const snapshot = baseSnapshot();
  snapshot.issues.push({
    number: 379,
    title: "Historical plan",
    state: "open",
    createdAt: "2026-12-14T13:25:00Z",
    updatedAt: "2026-12-14T13:25:00Z",
    authorLogin: "owner",
    body: "<!-- authored-by:assistant --> historical issue without an event block"
  });
  const result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));
});

test("requires machine-readable event metadata for assistant-authored records created after activation", () => {
  const snapshot = baseSnapshot();
  snapshot.issues[0].body = "<!-- authored-by:assistant -->\n" + taskBlock();
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("issue #381") && error.includes("no agent-event:v1 block")));
});

test("rejects duplicate event IDs across source records", () => {
  const snapshot = baseSnapshot();
  snapshot.issues.push({
    number: 382,
    title: "Duplicate event",
    state: "open",
    createdAt: "2026-12-14T14:33:00Z",
    updatedAt: "2026-12-14T14:33:00Z",
    authorLogin: "owner",
    body: "<!-- authored-by:assistant -->\n" + eventBlock({
      taskId: "task-382",
      executionId: "exec-382",
      eventId: "evt-381",
      occurredAt: "2026-12-14T14:33:00Z"
    })
  });
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("duplicates eventId evt-381")));
});

test("rejects forbidden agent identity and non-chronological recording timestamps", () => {
  const snapshot = baseSnapshot();
  const bad = {
    schemaVersion: 1,
    taskId: "task-381",
    executionId: "exec-381",
    eventId: "evt-381",
    agentId: "agent-legacy",
    occurredAt: "2026-12-14T14:30:00Z",
    runId: null
  };
  snapshot.issues[0].body = "<!-- authored-by:assistant -->\n<!-- agent-event:v1 -->\n```json\n" +
    JSON.stringify(bad) + "\n```\n<!-- /agent-event:v1 -->\n" + taskBlock();
  let result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("agentId is not part of the event contract")));

  snapshot.issues[0].body = "<!-- authored-by:assistant -->\n" + eventBlock({
    occurredAt: "2026-12-14T14:30:00Z",
    recordedAt: "2026-12-14T14:29:59Z"
  }) + "\n" + taskBlock();
  result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("recordedAt precedes occurredAt")));
});

test("requires trailers on canonical merge commits after the activation boundary", () => {
  const snapshot = baseSnapshot();
  snapshot.pullRequests[1].state = "closed";
  snapshot.pullRequests[1].mergedAt = "2026-12-14T14:40:03Z";
  snapshot.pullRequests[1].mergeCommitSha = MERGE_SHA;
  snapshot.pullRequests[1].mergeCommit = {
    sha: MERGE_SHA,
    committedAt: "2026-12-14T14:40:02Z",
    message: [
      "feat: merge event-aware work",
      "",
      "Task-Id: task-381",
      "Execution-Id: exec-merge-381",
      "Event-Id: evt-merge-381",
      "Occurred-At: 2026-12-14T14:40:01Z"
    ].join("\n")
  };
  let result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));

  snapshot.pullRequests[1].mergeCommit.message = "feat: merge without required metadata";
  result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("missing required task/execution/event commit trailers")));
});

test("rejects workflow evidence whose external run does not match the recorded head", () => {
  const snapshot = baseSnapshot();
  snapshot.workflowRuns[0].headSha = "e".repeat(64);
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("has a different head SHA")));
});

test("rejects a post-activation commit whose event time is later than its native commit time", () => {
  const snapshot = baseSnapshot();
  snapshot.pullRequests[1].commits[0].message = [
    "feat: malformed commit event",
    "",
    "Task-Id: task-381",
    "Execution-Id: exec-commit-381",
    "Event-Id: evt-commit-381",
    "Occurred-At: 2026-12-14T14:32:00Z"
  ].join("\n");
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("Occurred-At is later than the source-native commit timestamp")));
});

test("parses unique commit trailers without treating GitHub author accounts as worker identities", () => {
  const parsed = parseCommitTrailers([
    "Task-Id: issue-376",
    "Execution-Id: exec-376",
    "Event-Id: evt-376",
    "Occurred-At: 2026-12-14T14:53:16Z"
  ].join("\n"));
  assert.equal(parsed.hasAny, true);
  assert.deepEqual(parsed.duplicates, []);
  assert.equal(parsed.values["Task-Id"], "issue-376");
});

test("resolves non-null event runId to its source workflow run and time window", () => {
  const snapshot = baseSnapshot();
  snapshot.pullRequests[1].createdAt = "2026-12-14T14:29:50Z";
  snapshot.pullRequests[1].updatedAt = "2026-12-14T14:29:51Z";
  snapshot.pullRequests[1].body = "<!-- authored-by:assistant -->\\n" + eventBlock({
    eventId: "evt-pr-381",
    occurredAt: "2026-12-14T14:29:50Z",
    recordedAt: "2026-12-14T14:29:51Z"
  });
  snapshot.issues[0].createdAt = "2026-12-14T14:30:05Z";
  snapshot.issues[0].updatedAt = "2026-12-14T14:30:06Z";
  snapshot.issues[0].body = "<!-- authored-by:assistant -->\\n" + eventBlock({
    occurredAt: "2026-12-14T14:30:05Z",
    recordedAt: "2026-12-14T14:30:06Z",
    runId: "123"
  }) + "\\n" + taskBlock();
  snapshot.workflowRuns[0].createdAt = "2026-12-14T14:30:00Z";
  snapshot.workflowRuns[0].updatedAt = "2026-12-14T14:32:00Z";
  const result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\\n"));
  assert.equal(result.eventRunIdsChecked, 1);
});
