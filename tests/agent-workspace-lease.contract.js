"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const leaseRequest = require("../scripts/agent-workspace/lease-request");

function normalized(overrides = {}) {
  return {
    taskId: "repository-checks",
    commitSha: "c".repeat(64),
    execution: { executionId: "exec-12345-1" },
    files: [],
    ...overrides
  };
}

test("lease preflight preserves the source-native issue creation timestamp", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-lease-event-"));
  const eventPath = path.join(directory, "event.json");
  fs.writeFileSync(eventPath, JSON.stringify({
    issue: {
      created_at: "2026-12-15T00:27:05Z",
      updated_at: "2026-12-16T02:00:00Z"
    }
  }));
  assert.equal(
    leaseRequest.executionOccurredAt({ GITHUB_EVENT_NAME: "issues", GITHUB_EVENT_PATH: eventPath }),
    "2026-12-15T00:27:05Z"
  );
  assert.equal(
    leaseRequest.executionOccurredAt({
      GITHUB_EVENT_NAME: "issues",
      GITHUB_EVENT_PATH: eventPath,
      EXECUTION_OCCURRED_AT: "2026-12-15T00:27:05Z"
    }),
    "2026-12-15T00:27:05Z"
  );
});

test("issue reservations use issue identity and the declared task write set", () => {
  const result = leaseRequest.leaseReservation(
    normalized({ files: [{ operation: "write", path: "src/a.js" }] }),
    {
      checkpoint: { branch: "feat/issue-42" },
      writeSet: ["src/a.js", "tests/a.test.js"],
      sharedResources: ["agent-task-graph-manifest"]
    },
    42,
    { GITHUB_EVENT_NAME: "issues", GITHUB_RUN_ID: "12345" }
  );
  assert.equal(result.requiresLease, true);
  assert.equal(result.request.taskId, "issue-42");
  assert.equal(result.request.executionId, "exec-12345-1");
  assert.equal(result.request.workflowRunId, "12345");
  assert.equal(result.request.branch, "refs/heads/feat/issue-42");
  assert.deepEqual(result.request.writeSet, ["src/a.js", "tests/a.test.js"]);
  assert.deepEqual(result.request.sharedResources, ["agent-task-graph-manifest"]);
});

test("issue request paths outside the declared write set fail closed", () => {
  assert.throws(
    () => leaseRequest.leaseReservation(
      normalized({ files: [{ operation: "write", path: "src/secret.js" }] }),
      { checkpoint: { branch: "feat/issue-42" }, writeSet: ["src/a.js"], sharedResources: [] },
      42,
      { GITHUB_EVENT_NAME: "issues", GITHUB_RUN_ID: "12345" }
    ),
    /outside the task's declared lease writeSet/
  );
});

test("manual dispatch reserves its explicit file paths when no task metadata exists", () => {
  const result = leaseRequest.leaseReservation(
    normalized({ files: [
      { operation: "write", path: "docs/one.md" },
      { operation: "delete", path: "docs/two.md" }
    ] }),
    null,
    null,
    { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ID: "12346", GITHUB_REF_NAME: "main" }
  );
  assert.equal(result.requiresLease, true);
  assert.equal(result.request.taskId, "repository-checks");
  assert.equal(result.request.branch, "refs/heads/main");
  assert.deepEqual(result.request.writeSet, ["docs/one.md", "docs/two.md"]);
});

test("issue task reservations include registered generated outputs even when metadata omits them", () => {
  const result = leaseRequest.leaseReservation(
    normalized(),
    { checkpoint: { branch: "feat/issue-43" }, writeSet: ["src/a.js"], sharedResources: [] },
    43,
    { GITHUB_EVENT_NAME: "issues", GITHUB_RUN_ID: "12350" },
    { outputPaths: ["js/domain.js"] }
  );
  assert.equal(result.requiresLease, true);
  assert.deepEqual(result.request.writeSet, ["js/domain.js", "src/a.js"]);
});

test("read-only dispatches do not create unnecessary leases", () => {
  const result = leaseRequest.leaseReservation(
    normalized(),
    { checkpoint: { branch: "main" }, writeSet: [], sharedResources: [] },
    42,
    { GITHUB_EVENT_NAME: "issues", GITHUB_RUN_ID: "12347" }
  );
  assert.equal(result.requiresLease, false);
  assert.equal(result.request, null);
});


test("manual dispatch reserves registered generated outputs even without explicit file operations", () => {
  const result = leaseRequest.leaseReservation(
    normalized(),
    null,
    null,
    { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ID: "12349", GITHUB_REF_NAME: "main" },
    { outputPaths: ["js/domain.js", "service-worker.js"] }
  );
  assert.equal(result.requiresLease, true);
  assert.deepEqual(result.request.writeSet, ["js/domain.js", "service-worker.js"]);
});

test("shared-resource-only tasks still require a lease", () => {
  const result = leaseRequest.leaseReservation(
    normalized(),
    { checkpoint: { branch: "main" }, writeSet: [], sharedResources: ["release-manifest"] },
    42,
    { GITHUB_EVENT_NAME: "issues", GITHUB_RUN_ID: "12348" }
  );
  assert.equal(result.requiresLease, true);
  assert.deepEqual(result.request.writeSet, []);
  assert.deepEqual(result.request.sharedResources, ["release-manifest"]);
});

