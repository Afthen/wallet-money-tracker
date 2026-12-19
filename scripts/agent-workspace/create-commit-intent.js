"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { validateFilePath } = require("./request");
const { validateEventMetadata } = require("../agent-event-metadata");

function createCommitIntent({ request, acceptedRequest, result, runId, runAttempt }) {
  const id = String(runId || "");
  const attempt = String(runAttempt || "1");
  if (!/^\d+$/.test(id) || !/^\d+$/.test(attempt) || !Number.isSafeInteger(Number(id)) || Number(id) < 1 || !Number.isSafeInteger(Number(attempt)) || Number(attempt) < 1) throw new Error("commit intent requires exact positive numeric workflow run and attempt IDs.");
  if (!request || !acceptedRequest || !result || acceptedRequest.status !== "accepted" || result.status !== "success") {
    throw new Error("commit intent requires the accepted output envelope and a successful execution result.");
  }
  if (!Array.isArray(request.files) || !Array.isArray(acceptedRequest.files)) throw new Error("normalized and accepted request file inventories are required.");
  const execution = request.execution;
  if (!execution || execution.taskId !== request.taskId || execution.runId !== id) {
    throw new Error("normalized request execution identity differs from the owning workflow run.");
  }
  validateEventMetadata(execution, { requireRunId: true, requireRunIdField: true });
  const identity = value => ({
    requestId: value.requestId,
    taskId: value.taskId,
    executionProfile: value.executionProfile,
    sourceSha: value.sourceSha,
    commitSha: value.commitSha,
    execution: value.execution
  });
  const expected = identity(request);
  if (JSON.stringify(identity(acceptedRequest)) !== JSON.stringify(expected) ||
      result.requestId !== request.requestId || result.taskId !== request.taskId ||
      result.executionProfile !== request.executionProfile ||
      result.requestedCommitSha !== request.commitSha ||
      result.checkedOutCommitSha !== request.commitSha ||
      JSON.stringify(result.execution) !== JSON.stringify(execution)) {
    throw new Error("accepted request and execution result do not match the exact normalized request identity.");
  }
  const expectedFiles = request.files.map(file => ({
    operation: file.operation,
    path: file.path,
    sha256: file.operation === "write" ? crypto.createHash("sha256").update(file.content, "utf8").digest("hex") : null
  }));
  if (JSON.stringify(acceptedRequest.files) !== JSON.stringify(expectedFiles)) {
    throw new Error("accepted request file inventory differs from the normalized request.");
  }
  if (!Array.isArray(result.changedPaths) || result.changedPaths.length > 100) {
    throw new Error("changedPaths must be an array containing no more than 100 paths.");
  }
  const changed = result.changedPaths;
  const allowed = new Set(request.files.map(file => file.path));
  const tasks = JSON.parse(fs.readFileSync(path.join(__dirname, "tasks.json"), "utf8"));
  const task = tasks.tasks && tasks.tasks[request.taskId];
  if (!task || !Array.isArray(task.outputPaths)) throw new Error("request task has no registered output-path contract.");
  for (const outputPath of task.outputPaths) allowed.add(outputPath);
  const seen = new Set();
  for (const value of changed) {
    validateFilePath(value, { allowGenerated: true });
    if (!allowed.has(value)) throw new Error("changed path is outside the exact requested and registered output write set: " + value);
    if (seen.has(value)) throw new Error("changedPaths contains a duplicate path: " + value);
    seen.add(value);
  }
  const sorted = [...changed].sort();
  if (JSON.stringify(changed) !== JSON.stringify(sorted)) throw new Error("changedPaths must be sorted deterministically.");
  if (changed.length === 0) return { status: "no_changes", changedPaths: [] };
  const commitEventId = "commit-" + id + "-" + attempt;
  if (commitEventId === execution.eventId) throw new Error("commit event ID must be distinct from the workspace execution event.");
  return {
    schemaVersion: 1,
    status: "ready",
    runId: id,
    runAttempt: attempt,
    requestId: request.requestId,
    taskId: request.taskId,
    executionId: execution.executionId,
    sourceEventId: execution.eventId,
    commitEventId,
    changedPaths: changed
  };
}

function main(env = process.env) {
  const inputDir = env.AGENT_WORKSPACE_INPUT;
  const outputDir = env.AGENT_WORKSPACE_OUTPUT;
  if (!inputDir || !outputDir) throw new Error("workspace input and output directories are required.");
  const request = JSON.parse(fs.readFileSync(path.join(inputDir, "request.json"), "utf8"));
  const acceptedRequest = JSON.parse(fs.readFileSync(path.join(outputDir, "request.json"), "utf8"));
  const result = JSON.parse(fs.readFileSync(path.join(outputDir, "result.json"), "utf8"));
  const intent = createCommitIntent({ request, acceptedRequest, result, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT });
  if (intent.status === "ready") {
    fs.writeFileSync(path.join(outputDir, "commit-intent.json"), JSON.stringify(intent, null, 2) + "\n");
  }
  process.stdout.write(JSON.stringify(intent) + "\n");
  return intent;
}

if (require.main === module) {
  try { main(); }
  catch (error) {
    process.stderr.write(String(error.message || error) + "\n");
    process.exitCode = 1;
  }
}

module.exports = { createCommitIntent, main };
