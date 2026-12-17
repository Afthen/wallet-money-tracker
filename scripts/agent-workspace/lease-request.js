"use strict";

const fs = require("node:fs");
const path = require("node:path");
const workspaceRequest = require("./request");
const { metadataFromIssue } = require("../validate-agent-task-graph");
const { eventOccurredAt } = require("../agent-event-metadata");
const { reservationRequest: durableReservationRequest } = require("./reservation-request");

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
}

function writeOutputs(values, env = process.env) {
  if (!env.GITHUB_OUTPUT) return;
  const lines = Object.entries(values).map(([key, value]) => {
    const text = String(value ?? "").replaceAll("\r", " ").replaceAll("\n", " ");
    return key + "=" + text;
  });
  fs.appendFileSync(env.GITHUB_OUTPUT, lines.join("\n") + "\n");
}

function executionOccurredAt(env) {
  return env.EXECUTION_OCCURRED_AT || eventOccurredAt(env);
}

function rawDispatchRequest(env, payload) {
  if (env.GITHUB_EVENT_NAME === "issues") {
    const issue = payload.issue || {};
    workspaceRequest.assertAuthorizedActor(env.ISSUE_USER, env.REPOSITORY_OWNER);
    if (!String(env.ISSUE_TITLE || issue.title || "").startsWith("[AGENT WORKSPACE]")) {
      throw new Error("dispatch issue title must begin with [AGENT WORKSPACE].");
    }
    return workspaceRequest.parseIssueBody(issue.body || env.ISSUE_BODY || "");
  }
  if (env.GITHUB_EVENT_NAME === "workflow_dispatch") {
    workspaceRequest.assertAuthorizedActor(env.DISPATCH_ACTOR, env.REPOSITORY_OWNER);
    return env.REQUEST_JSON
      ? JSON.parse(env.REQUEST_JSON)
      : {
          schemaVersion: 1,
          taskId: env.TASK_ID,
          executionProfile: env.EXECUTION_PROFILE,
          files: []
        };
  }
  throw new Error("unsupported workspace dispatch event.");
}

function main(env = process.env) {
  const inputDir = env.AGENT_WORKSPACE_INPUT;
  const outputDir = env.AGENT_WORKSPACE_OUTPUT;
  if (!inputDir || !outputDir) throw new Error("workspace input/output paths are required.");
  fs.mkdirSync(inputDir, { recursive: true });
  fs.mkdirSync(outputDir, { recursive: true });
  const runId = String(env.GITHUB_RUN_ID || "");
  const attempt = String(env.GITHUB_RUN_ATTEMPT || "1");
  const executionId = env.EXECUTION_ID || "exec-" + runId + "-" + attempt;
  const eventId = env.EVENT_ID || "evt-" + runId + "-" + attempt;
  const occurredAt = executionOccurredAt(env);
  const normalizedEnv = {
    ...env,
    EXECUTION_ID: executionId,
    EVENT_ID: eventId,
    EXECUTION_OCCURRED_AT: occurredAt
  };
  const startedAt = new Date().toISOString();
  try {
    const payload = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
    const raw = rawDispatchRequest(normalizedEnv, payload);
    const tasks = JSON.parse(fs.readFileSync(path.join(__dirname, "tasks.json"), "utf8"));
    const normalized = workspaceRequest.validateRequest(raw, tasks, normalizedEnv);
    const issue = payload.issue || null;
    const taskMetadata = issue ? metadataFromIssue(issue) : null;
    const taskDefinition = tasks.tasks[normalized.taskId];
    const durableReservation = durableReservationRequest(normalized, taskMetadata, issue?.number, normalizedEnv, taskDefinition, env.TARGET_BRANCH_SHA);
    writeJson(path.join(inputDir, "request.json"), normalized);
    writeJson(path.join(outputDir, "reservation-request.json"), durableReservation.request || { schemaVersion: 1, requiresReservation: false });
    writeJson(path.join(outputDir, "reservation-checkpoint.json"), durableReservation.checkpoint || {});
    writeJson(path.join(outputDir, "request.json"), {
      schemaVersion: 1,
      status: "accepted",
      requestId: normalized.requestId,
      taskId: normalized.taskId,
      executionProfile: normalized.executionProfile,
      sourceSha: normalized.sourceSha,
      commitSha: normalized.commitSha,
      execution: normalized.execution,
      files: normalized.files.map(file => ({
        operation: file.operation,
        path: file.path
      }))
    });
    writeJson(path.join(outputDir, "result.json"), {
      schemaVersion: 1,
      status: "not_started",
      requestId: normalized.requestId,
      taskId: normalized.taskId,
      executionProfile: normalized.executionProfile,
      execution: normalized.execution,
      requestedCommitSha: normalized.commitSha,
      checkedOutCommitSha: null,
      controllerCommitSha: env.CONTROLLER_SHA || null,
      runner: { os: env.RUNNER_OS || process.platform, nodeVersion: process.version },
      commands: [],
      changedPaths: [],
      patchFile: null,
      artifacts: [],
      errors: [],
      startedAt,
      finishedAt: null,
      durationMs: 0,
      limitations: ["Workspace execution is gated by a durable task-owned reservation."]
    });
    writeOutputs({
      valid: "true",
      requires_reservation: durableReservation.requiresReservation ? "true" : "false",
      reservation_request_json: durableReservation.request ? JSON.stringify(durableReservation.request) : "",
      reservation_checkpoint_json: durableReservation.checkpoint ? JSON.stringify(durableReservation.checkpoint) : "",
      execution_id: normalized.execution.executionId,
      event_id: normalized.execution.eventId,
      occurred_at: normalized.execution.occurredAt,
      task_id: normalized.taskId,
      source_sha: normalized.sourceSha,
      commit_sha: normalized.commitSha,
      checkpoint_sha: durableReservation.checkpoint?.checkpointSha || normalized.commitSha,
      target_branch_sha: durableReservation.request?.targetBranchSha || "",
      requires_chromium: tasks.tasks[normalized.taskId].requiresChromium ? "true" : "false",
      request_id: normalized.requestId,
      branch: durableReservation.request?.branch || taskMetadata?.checkpoint?.branch || env.GITHUB_REF_NAME || ""
    }, env);
  } catch (error) {
    const message = String(error.message || error).slice(0, 1000);
    writeJson(path.join(outputDir, "request.json"), {
      schemaVersion: 1,
      status: "rejected",
      issueNumber: env.ISSUE_NUMBER || null,
      error: message
    });
    writeJson(path.join(outputDir, "result.json"), {
      schemaVersion: 1,
      status: "rejected",
      requestId: null,
      taskId: null,
      executionProfile: null,
      execution: null,
      requestedCommitSha: null,
      checkedOutCommitSha: null,
      controllerCommitSha: env.CONTROLLER_SHA || null,
      runner: { os: env.RUNNER_OS || process.platform, nodeVersion: process.version },
      commands: [],
      changedPaths: [],
      patchFile: null,
      artifacts: [],
      errors: [message],
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: 0,
      limitations: ["Request rejected before repository checkout."]
    });
    writeOutputs({ valid: "false", requires_reservation: "false" }, env);
    process.stderr.write(message + "\n");
    process.exitCode = 1;
  }
}

if (require.main === module) {
  try { main(); }
  catch (error) {
    process.stderr.write(String(error.message || error) + "\n");
    process.exitCode = 1;
  }
}

module.exports = { rawDispatchRequest, durableReservationRequest, executionOccurredAt, main };
