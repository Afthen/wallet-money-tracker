"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createCommitIntent, main } = require("../../scripts/agent-workspace/create-commit-intent");

const runId = "123456789";
const runAttempt = "2";
const request = {
  schemaVersion: 1,
  requestId: "req-0123456789abcdef0123456789abcdef",
  taskId: "repository-checks",
  executionProfile: "github-hosted-ephemeral",
  sourceSha: "a".repeat(40),
  commitSha: "b".repeat(40),
  execution: { taskId: "repository-checks", executionId: "exec-123", eventId: "evt-123", runId }
};
const acceptedRequest = {
  schemaVersion: 1,
  status: "accepted",
  requestId: request.requestId,
  taskId: request.taskId,
  executionProfile: request.executionProfile,
  sourceSha: request.sourceSha,
  commitSha: request.commitSha,
  execution: request.execution,
  files: [{ operation: "write", path: "src/example.js", sha256: require("node:crypto").createHash("sha256").update("example").digest("hex") }]
};
const normalized = {
  ...request,
  files: [{ operation: "write", path: "src/example.js", content: "example" }]
};
const result = {
  schemaVersion: 1,
  status: "success",
  requestId: request.requestId,
  taskId: request.taskId,
  executionProfile: request.executionProfile,
  execution: request.execution,
  requestedCommitSha: request.commitSha,
  checkedOutCommitSha: request.commitSha,
  changedPaths: ["src/example.js"]
};
const make = (overrides = {}) => createCommitIntent({
  request: normalized,
  acceptedRequest,
  result: { ...result, ...overrides },
  runId,
  runAttempt
});

test("creates deterministic intent only from matching accepted request and successful result", () => {
  const intent = make();
  assert.equal(intent.status, "ready");
  assert.equal(intent.runId, runId);
  assert.equal(intent.runAttempt, runAttempt);
  assert.equal(intent.requestId, request.requestId);
  assert.equal(intent.executionId, request.execution.executionId);
  assert.equal(intent.sourceEventId, request.execution.eventId);
  assert.equal(intent.commitEventId, "commit-" + runId + "-" + runAttempt);
  assert.deepEqual(intent.changedPaths, ["src/example.js"]);
});

test("returns no_changes without manufacturing a commit intent", () => {
  const intent = make({ changedPaths: [] });
  assert.deepEqual(intent, { status: "no_changes", changedPaths: [] });
});

test("rejects a missing or unaccepted output request envelope", () => {
  assert.throws(() => createCommitIntent({ request: normalized, acceptedRequest: { ...acceptedRequest, status: "rejected" }, result, runId, runAttempt }), /accepted output envelope/);
});

test("rejects request, task, execution, run, and checkout identity mismatches", () => {
  assert.throws(() => createCommitIntent({ request: normalized, acceptedRequest: { ...acceptedRequest, requestId: "other" }, result, runId, runAttempt }), /exact normalized request identity/);
  assert.throws(() => make({ taskId: "other" }), /exact normalized request identity/);
  assert.throws(() => make({ checkedOutCommitSha: "c".repeat(40) }), /exact normalized request identity/);
  assert.throws(() => createCommitIntent({ request: { ...normalized, execution: { ...request.execution, runId: "999" } }, acceptedRequest, result, runId, runAttempt }), /owning workflow run/);
  assert.throws(() => createCommitIntent({ request: normalized, acceptedRequest, result: { ...result, status: "failure" }, runId, runAttempt }), /successful execution result/);
});

test("rejects malformed, duplicate, unsorted, and out-of-write-set changed paths", () => {
  assert.throws(() => make({ changedPaths: ["../escape"] }));
  assert.throws(() => make({ changedPaths: ["src/example.js", "src/example.js"] }), /duplicate/);
  assert.throws(() => make({ changedPaths: ["src/z.js", "src/a.js"] }), /sorted/);
  assert.throws(() => make({ changedPaths: ["README.md"] }), /outside the exact/);
});

test("requires exact numeric workflow run and attempt identifiers", () => {
  for (const [badRun, badAttempt] of [["", "1"], ["run-1", "1"], [runId, "0"], [runId, "1.5"]]) {
    assert.throws(() => createCommitIntent({ request: normalized, acceptedRequest, result, runId: badRun, runAttempt: badAttempt }));
  }
});

test("writes intent only for changed paths and reads the accepted envelope from output", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "commit-intent-"));
  const input = path.join(root, "input");
  const output = path.join(root, "output");
  fs.mkdirSync(input);
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(input, "request.json"), JSON.stringify(normalized));
  fs.writeFileSync(path.join(output, "request.json"), JSON.stringify(acceptedRequest));
  fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(result));
  const intent = main({ AGENT_WORKSPACE_INPUT: input, AGENT_WORKSPACE_OUTPUT: output, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: runAttempt });
  assert.equal(intent.status, "ready");
  assert.ok(fs.existsSync(path.join(output, "commit-intent.json")));
  fs.rmSync(path.join(output, "commit-intent.json"));
  fs.writeFileSync(path.join(output, "result.json"), JSON.stringify({ ...result, changedPaths: [] }));
  const noChanges = main({ AGENT_WORKSPACE_INPUT: input, AGENT_WORKSPACE_OUTPUT: output, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: runAttempt });
  assert.equal(noChanges.status, "no_changes");
  assert.equal(fs.existsSync(path.join(output, "commit-intent.json")), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("workflow creates intent before checkpoint and includes its outcome in the failure gate", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../../.github/workflows/agent-workspace.yml"), "utf8");
  assert.ok(workflow.indexOf("id: commit_intent") < workflow.indexOf("id: checkpoint"));
  assert.match(workflow, /COMMIT_INTENT: \$\{\{ steps\.commit_intent\.outcome \}\}/);
  assert.match(workflow, /"\$COMMIT_INTENT"/);
  assert.match(workflow, /GITHUB_RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}/);
});
