"use strict";

const fs = require("node:fs");
const path = require("node:path");

function createCommitIntent({ request, result, runId, runAttempt }) {
  const id = String(runId || "");
  const attempt = String(runAttempt || "1");
  if (!/^\\d+$/.test(id) || !/^\\d+$/.test(attempt)) throw new Error("commit intent requires exact numeric workflow run and attempt IDs.");
  if (!request || !result || result.status !== "success" || request.status !== "accepted") {
    throw new Error("commit intent can only be created for an accepted, successful workspace execution.");
  }
  const execution = request.execution;
  if (!execution || !execution.executionId || !execution.eventId || String(execution.runId) !== id) {
    throw new Error("commit intent execution identity differs from the owning workflow run.");
  }
  const finished = Date.parse(result.finishedAt);
  if (!Number.isFinite(finished)) throw new Error("successful workspace result must contain a valid finishedAt timestamp.");
  const occurredAt = new Date(Math.floor(finished / 1000) * 1000).toISOString();
  const commitEventId = "commit-" + id + "-" + attempt;
  if (commitEventId === execution.eventId) throw new Error("commit event ID must be distinct from the workspace execution event.");
  return {
    schemaVersion: 1,
    runId: id,
    runAttempt: attempt,
    executionId: execution.executionId,
    sourceEventId: execution.eventId,
    commitEventId,
    occurredAt
  };
}

function main(env = process.env) {
  const inputDir = env.AGENT_WORKSPACE_INPUT;
  const outputDir = env.AGENT_WORKSPACE_OUTPUT;
  if (!inputDir || !outputDir) throw new Error("workspace input and output directories are required.");
  const request = JSON.parse(fs.readFileSync(path.join(inputDir, "request.json"), "utf8"));
  const result = JSON.parse(fs.readFileSync(path.join(outputDir, "result.json"), "utf8"));
  const intent = createCommitIntent({
    request, result, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT
  });
  fs.writeFileSync(path.join(outputDir, "commit-intent.json"), JSON.stringify(intent, null, 2) + "\\n");
  process.stdout.write(JSON.stringify(intent) + "\\n");
  return intent;
}

if (require.main === module) {
  try { main(); }
  catch (error) {
    process.stderr.write(String(error.message || error) + "\\n");
    process.exitCode = 1;
  }
}

module.exports = { createCommitIntent, main };
