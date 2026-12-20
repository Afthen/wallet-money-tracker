"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { validateRequest, normalizeExecution } = require("../scripts/agent-workspace/request");
const { runCommand } = require("../scripts/agent-workspace/execute");
const { createCheckpoint } = require("../scripts/agent-workspace/create-checkpoint");
const { verifyCheckpoint } = require("../scripts/agent-workspace/verify-checkpoint");
const { writeManifest } = require("../scripts/agent-workspace/artifact-manifest");
const { createEventMetadata, validateEventMetadata, validateUtcTimestamp, renderEventMetadata, parseEventMetadata, toCommitTrailers } = require("../scripts/agent-event-metadata");

const tasks = { tasks: { "repository-checks": {} } };
const sourceEnv = { ...process.env, GITHUB_EVENT_NAME: "issues", GITHUB_SHA: "a".repeat(40) };
const validate = (value, _tasks = tasks) => validateRequest(value, tasks, sourceEnv);
const request = overrides => ({
  schemaVersion: 1,
  taskId: "repository-checks",
  executionProfile: "github-hosted-ephemeral",
  files: [],
  ...overrides
});
function temporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "wallet-workspace-checkpoint-"));
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}
function fixture() {
  const root = temporaryDirectory();
  const input = path.join(root, "input");
  const output = path.join(root, "output");
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(input);
  fs.mkdirSync(output);
  fs.mkdirSync(workspace);
  execFileSync("git", ["init"], { cwd: workspace, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.invalid"], { cwd: workspace });
  execFileSync("git", ["config", "user.name", "Workspace Test"], { cwd: workspace });
  fs.writeFileSync(path.join(workspace, "README.md"), "base\\n");
  execFileSync("git", ["add", "README.md"], { cwd: workspace });
  execFileSync("git", ["commit", "-m", "base"], { cwd: workspace, stdio: "ignore" });
  fs.writeFileSync(path.join(workspace, "README.md"), "verified candidate\\n");
  execFileSync("git", ["add", "README.md"], { cwd: workspace });
  const candidateTreeSha = execFileSync("git", ["write-tree"], { cwd: workspace, encoding: "utf8" }).trim();
  const normalized = validate(request(), tasks);
  const requestPath = path.join(input, "request.json");
  writeJson(requestPath, normalized);
  fs.writeFileSync(path.join(output, "command-01.log"), "all checks passed\n");
  fs.writeFileSync(path.join(output, "workspace.patch"), "diff --git a/example b/example\n");
  writeJson(path.join(output, "request.json"), {
    schemaVersion: 1, status: "accepted", requestId: normalized.requestId,
    taskId: normalized.taskId, executionProfile: normalized.executionProfile,
    commitSha: normalized.commitSha, execution: normalized.execution, files: []
  });
  const result = {
    schemaVersion: 1,
    status: "success",
    requestId: normalized.requestId,
    taskId: normalized.taskId,
    executionProfile: normalized.executionProfile,
    execution: normalized.execution,
    requestedCommitSha: normalized.commitSha,
    checkedOutCommitSha: normalized.commitSha,
    candidateTreeSha,
    controllerCommitSha: "b".repeat(40),
    runner: { os: "linux", nodeVersion: "v22.0.0" },
    startedAt: "2026-12-14T12:00:00.000Z",
    finishedAt: "2026-12-14T12:00:02.000Z",
    durationMs: 2000,
    commands: [{ id: "node-regression", argv: ["npm", "run", "test"], logFile: "command-01.log", exitCode: 0, logBytes: 17, overflow: false, timedOut: false, durationMs: 1000 }],
    changedPaths: ["example.js"],
    patchFile: "workspace.patch",
    artifacts: ["command-01.log", "workspace.patch"],
    errors: [],
    limitations: ["Runner filesystem is ephemeral."]
  };
  writeJson(path.join(output, "result.json"), result);
  return { root, input, output, requestPath, normalized, workspace, candidateTreeSha };
}
test("uses controller-provided execution identity consistently across jobs", () => {
  const env = {
    ...sourceEnv,
    EXECUTION_ID: "exec-49500000001-1",
    EVENT_ID: "evt-49500000001-1",
    GITHUB_RUN_ID: "49500000001"
  };
  const value = validateRequest(request(), tasks, env);
  assert.equal(value.execution.executionId, env.EXECUTION_ID);
  assert.equal(value.execution.eventId, env.EVENT_ID);
  assert.equal(Object.hasOwn(value.execution, "occurredAt"), false);
  assert.equal(value.execution.runId, env.GITHUB_RUN_ID);
});

test("normalizes task, execution, and event identifiers with bounded defaults", () => {
  const value = validate(request(), tasks);
  assert.equal(value.execution.taskId, "repository-checks");
  assert.match(value.execution.executionId, /^exec-/);
  assert.match(value.execution.eventId, /^evt-/);
  assert.equal(Object.hasOwn(value.execution, "occurredAt"), false);
  assert.equal(value.execution.runId, process.env.GITHUB_RUN_ID || null);
  const replay = validate(request(), tasks);
  assert.equal(replay.execution.taskId, value.execution.taskId);
  assert.notEqual(replay.execution.executionId, value.execution.executionId);
  assert.notEqual(replay.execution.eventId, value.execution.eventId);
  assert.equal(value.execution.iteration, 1);
  assert.equal(value.execution.maxIterations, 5);
  assert.equal(value.execution.parentExecutionId, null);
  assert.equal(value.execution.timeBudgetSeconds, 1800);
  assert.equal(value.execution.outputBudgetBytes, 5 * 1024 * 1024);
  assert.equal(value.execution.fileBudget, 20);
});
test("keeps source event time out of generated execution identity", () => {
  const value = normalizeExecution(undefined, "repository-checks", {
    ISSUE_CREATED_AT: "2026-12-14T11:30:00Z",
    GITHUB_RUN_ID: "49276483792"
  });
  assert.equal(value.taskId, "repository-checks");
  assert.equal(Object.hasOwn(value, "occurredAt"), false);
  assert.equal(value.runId, "49276483792");
});
test("accepts a later iteration only with a distinct causal parent", () => {
  const value = validate(request({
    execution: { iteration: 2, maxIterations: 4, parentExecutionId: "exec-prior-001", parentCheckpointSha256: "c".repeat(64) }
  }), tasks);
  assert.equal(value.execution.iteration, 2);
  assert.equal(value.execution.parentExecutionId, "exec-prior-001");
  assert.equal(value.execution.parentCheckpointSha256, "c".repeat(64));
  assert.throws(() => validate(request({
    execution: { iteration: 2, maxIterations: 4 }
  }), tasks), /must identify their parent/);
  const regenerated = validate(request({
    execution: { iteration: 2, maxIterations: 4, parentExecutionId: "exec-prior-002", parentCheckpointSha256: "d".repeat(64) }
  }), tasks);
  assert.equal(regenerated.execution.taskId, "repository-checks");
  assert.notEqual(regenerated.execution.executionId, value.execution.executionId);
});
test("rejects iteration overflow, malformed identities, and out-of-range budgets", () => {
  assert.throws(() => validate(request({ execution: { iteration: 6, maxIterations: 5 } }), tasks), /maxIterations/);
  assert.throws(() => validate(request({ execution: { agentId: "Agent With Spaces" } }), tasks), /agentId is not part of the event contract/);
  assert.throws(() => validate(request({ execution: { occurredAt: "2026-12-14T12:00:00+08:00" } }), tasks), /generated by the controller/);
  assert.throws(() => validate(request({ execution: { runId: "invalid run id" } }), tasks), /generated by the controller/);
  assert.throws(() => validate(request({ execution: { executionId: "exec-reused" } }), tasks), /generated by the controller/);
  assert.throws(() => validate(request({ execution: { timeBudgetSeconds: 18001 } }), tasks), /timeBudgetSeconds/);
  assert.throws(() => validate(request({ execution: { outputBudgetBytes: 11 * 1024 * 1024 } }), tasks), /outputBudgetBytes/);
  assert.throws(() => validate(request({ execution: { fileBudget: 0 } }), tasks), /fileBudget/);
  assert.throws(() => validate(request({ files: [{ operation: "delete", path: "README.md" }], execution: { fileBudget: 0 } }), tasks), /fileBudget/);
});
test("enforces per-command output caps instead of only reporting oversized logs", async () => {
  const directory = temporaryDirectory();
  const result = await runCommand({
    argv: ["node", "-e", "process.stdout.write('x'.repeat(4096))"],
    timeoutSeconds: 10
  }, process.cwd(), path.join(directory, "limited.log"), 128);
  assert.equal(result.overflow, true);
  assert.equal(result.logBytes, 128);
  assert.equal(fs.statSync(path.join(directory, "limited.log")).size, 128);
});
test("creates and independently verifies a restart-safe success checkpoint", () => {
  const f = fixture();
  try {
    const checkpoint = createCheckpoint(f.requestPath, f.output);
    assert.equal(checkpoint.status, "success");
    assert.equal(checkpoint.candidateTreeSha, f.candidateTreeSha);
    assert.equal(checkpoint.execution.executionId, f.normalized.execution.executionId);
    assert.equal(checkpoint.artifacts.length, 3);
    writeManifest(f.output);
    const verified = verifyCheckpoint(f.requestPath, f.output, f.workspace);
    assert.equal(verified.valid, true);
    assert.equal(verified.checkpointId, checkpoint.checkpointId);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
test("independent verification rejects a workspace changed after candidate verification", () => {
  const f = fixture();
  try {
    createCheckpoint(f.requestPath, f.output);
    fs.writeFileSync(path.join(f.workspace, "README.md"), "changed after verification\\n");
    execFileSync("git", ["add", "README.md"], { cwd: f.workspace });
    writeManifest(f.output);
    assert.throws(() => verifyCheckpoint(f.requestPath, f.output, f.workspace), /workspace tree differs/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
test("independent verification rejects a checkpoint with a stale candidate tree SHA", () => {
  const f = fixture();
  try {
    createCheckpoint(f.requestPath, f.output);
    const checkpointPath = path.join(f.output, "checkpoint.json");
    const checkpoint = JSON.parse(fs.readFileSync(checkpointPath, "utf8"));
    checkpoint.candidateTreeSha = "d".repeat(40);
    writeJson(checkpointPath, checkpoint);
    writeManifest(f.output);
    assert.throws(() => verifyCheckpoint(f.requestPath, f.output, f.workspace), /Checkpoint state differs/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
test("independent verification rejects tampered artifacts and stale manifests", () => {
  const f = fixture();
  try {
    createCheckpoint(f.requestPath, f.output);
    writeManifest(f.output);
    fs.appendFileSync(path.join(f.output, "workspace.patch"), "tampered");
    assert.throws(() => verifyCheckpoint(f.requestPath, f.output, f.workspace), /inventory or digest/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
test("independent verification rejects output files omitted from the checkpoint", () => {
  const f = fixture();
  try {
    createCheckpoint(f.requestPath, f.output);
    fs.writeFileSync(path.join(f.output, "untracked-output.txt"), "not checkpointed");
    writeManifest(f.output);
    assert.throws(() => verifyCheckpoint(f.requestPath, f.output, f.workspace), /complete manifest inventory/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});
test("checkpoint binds the exact result digest", () => {
  const f = fixture();
  try {
    createCheckpoint(f.requestPath, f.output);
    writeManifest(f.output);
    const resultPath = path.join(f.output, "result.json");
    const result = JSON.parse(fs.readFileSync(resultPath, "utf8"));
    result.errors.push("post-checkpoint mutation");
    writeJson(resultPath, result);
    assert.throws(() => verifyCheckpoint(f.requestPath, f.output, f.workspace), /inventory or digest/);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
});

test("creates timestamp-free task correlation with unique execution and event IDs", () => {
  const env = { GITHUB_RUN_ID: "49276483792", ISSUE_CREATED_AT: "2026-12-14T11:30:00Z" };
  const first = createEventMetadata(env, "repository-checks");
  const second = createEventMetadata(env, "repository-checks");
  assert.equal(first.taskId, "repository-checks");
  assert.equal(Object.hasOwn(first, "agentId"), false);
  assert.notEqual(first.executionId, second.executionId);
  assert.notEqual(first.eventId, second.eventId);
  assert.equal(Object.hasOwn(first, "occurredAt"), false);
  assert.equal(first.runId, env.GITHUB_RUN_ID);
});

test("does not copy issue timestamps into generated event identity", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-event-"));
  const file = path.join(root, "event.json");
  fs.writeFileSync(file, JSON.stringify({ issue: { created_at: "2026-12-14T11:30:00Z" } }));
  assert.equal(Object.hasOwn(createEventMetadata({ GITHUB_EVENT_NAME: "issues", GITHUB_EVENT_PATH: file }, "repository-checks"), "occurredAt"), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("requires strict UTC RFC 3339 event timestamps", () => {
  assert.equal(validateUtcTimestamp("2026-12-14T11:30:00.123Z"), "2026-12-14T11:30:00.123Z");
  assert.throws(() => validateUtcTimestamp("2026-12-14T19:30:00+08:00"), /UTC RFC 3339/);
  assert.throws(() => validateUtcTimestamp("not-a-time"), /UTC RFC 3339/);
  assert.throws(() => validateUtcTimestamp("2026-02-31T11:30:00Z"), /invalid calendar date/);
  assert.throws(() => validateEventMetadata({ taskId: "repository-checks", executionId: "exec-a", eventId: "evt-a", occurredAt: "2026-12-14T19:30:00+08:00", runId: null }), /UTC RFC 3339/);
});

test("requires an explicit nullable runId field in workspace execution records", () => {
  const metadata = createEventMetadata({}, "repository-checks");
  assert.doesNotThrow(() => validateEventMetadata(metadata, { requireRunIdField: true }));
  const { runId, ...missingRunId } = metadata;
  assert.equal(runId, null);
  assert.throws(() => validateEventMetadata(missingRunId, { requireRunIdField: true }), /runId field must be present/);
});

test("rejects duplicate event identities and validates optional recording time", () => {
  const metadata = createEventMetadata({ ISSUE_CREATED_AT: "2026-12-14T11:30:00Z" }, "repository-checks");
  assert.throws(() => validateEventMetadata({ ...metadata, eventId: metadata.executionId }), /must be distinct/);
  assert.doesNotThrow(() => validateEventMetadata({ ...metadata, recordedAt: "2026-12-14T11:31:00Z" }));
  assert.throws(() => validateEventMetadata({ ...metadata, recordedAt: "2026-12-14T19:31:00+08:00" }), /UTC RFC 3339/);
});

test("renders and parses a machine-readable issue/PR metadata block", () => {
  const metadata = createEventMetadata({ ISSUE_CREATED_AT: "2026-12-14T11:30:00Z" }, "repository-checks");
  const body = "Issue description\n\n" + renderEventMetadata(metadata);
  assert.deepEqual(parseEventMetadata(body), { schemaVersion: 3, ...metadata });
  assert.throws(() => parseEventMetadata("no metadata"), /markers/);
});

test("emits commit trailers and includes run ID only when applicable", () => {
  const metadata = createEventMetadata({ ISSUE_CREATED_AT: "2026-12-14T11:30:00Z", GITHUB_RUN_ID: "49276483792" }, "repository-checks");
  const trailers = toCommitTrailers(metadata);
  assert.match(trailers, /Task-Id: repository-checks/);
  assert.doesNotMatch(trailers, /Agent-Id:/);
  assert.match(trailers, /Execution-Id: exec-/);
  assert.match(trailers, /Event-Id: evt-/);
  assert.doesNotMatch(trailers, /Occurred-At:/);
  assert.match(trailers, /Run-Id: 49276483792/);
  assert.doesNotMatch(toCommitTrailers(createEventMetadata({}, "repository-checks")), /Run-Id:/);
});
