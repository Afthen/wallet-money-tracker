"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const registry = require("./agent-reservation-registry");

const TASK_ID_PREFIX = "issue-500-live-reservation-acceptance";
const TASK_ID = TASK_ID_PREFIX + "-default";
const TEST_RESOURCE = "live-acceptance:issue-500";
function resourceForAcceptance(acceptanceId = "default") { return TEST_RESOURCE + ":" + acceptanceId; }
const BRANCH = "refs/heads/feat/500-durable-reservation-acceptance";
const TRANSFERRED_OWNER = "acceptance-owner-b";

function requireSha(value, name) {
  if (typeof value !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value)) {
    throw new Error(name + " must be an exact 40- or 64-character commit SHA.");
  }
  return value.toLowerCase();
}

function taskIdForAcceptance(acceptanceId = "default") {
  if (typeof acceptanceId !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(acceptanceId) || acceptanceId.length > 40) {
    throw new Error("acceptanceId must be a unique lowercase slug of at most 40 characters.");
  }
  return TASK_ID_PREFIX + "-" + acceptanceId;
}

function buildAcceptanceRequest({ sourceSha, targetBranchSha, ownerId, acceptanceId = "default" }) {
  return registry.normalizeRequest({
    taskId: taskIdForAcceptance(acceptanceId),
    ownerId: String(ownerId || "").toLowerCase(),
    branch: BRANCH,
    sourceSha: requireSha(sourceSha, "sourceSha"),
    targetBranchSha: requireSha(targetBranchSha, "targetBranchSha"),
    writeSet: [],
    sharedResources: [resourceForAcceptance(acceptanceId)]
  });
}

function buildInitialCheckpoint({ sourceSha, targetBranchSha }) {
  return {
    sourceSha: requireSha(sourceSha, "sourceSha"),
    checkpointSha: requireSha(targetBranchSha, "targetBranchSha")
  };
}

function reservationIdForTask(taskId = TASK_ID) {
  return "reservation-" + crypto.createHash("sha256").update(taskId, "utf8").digest("hex").slice(0, 32);
}

function verifyLiveAcceptanceState(input, expected) {
  registry.validateRegistry(input);
  const taskId = expected.taskId || TASK_ID;
  const events = input.audit.filter(event => event.taskId === taskId);
  const active = input.reservations.find(item => item.reservationId === expected.reservationId);
  const ops = events.map(event => event.operation);

  if (expected.phase === "acquire" || expected.phase === "resume") {
    if (!active || active.status !== "active" ||
        (expected.phase === "acquire" ? (expected.fencingToken !== 0 || active.fencingToken < 1) : active.fencingToken !== expected.fencingToken) ||
        active.ownerId !== "afthen" || active.checkpoint.checkpointSha !== expected.checkpointSha ||
        active.sharedResources.length !== 1 || active.sharedResources[0] !== resourceForAcceptance(taskId.slice(TASK_ID_PREFIX.length + 1))) {
      throw new Error("same-task reservation is not persisted with its original identity/checkpoint/token.");
    }
    if (ops.join(",") !== "acquire") {
      throw new Error("acquire/resume must leave exactly one acquire event and no session/expiry events.");
    }
  } else if (expected.phase === "transfer") {
    if (!active || active.status !== "active" || active.fencingToken <= expected.fencingToken ||
        active.ownerId !== TRANSFERRED_OWNER || active.checkpoint.checkpointSha !== expected.checkpointSha) {
      throw new Error("explicit transfer did not persist the new owner, exact checkpoint, and higher fencing token.");
    }
    if (ops.join(",") !== "acquire,transfer") {
      throw new Error("transfer audit must follow exactly one acquisition.");
    }
    if (events[1].fencingToken !== active.fencingToken ||
        events[1].previousOwnerId !== "afthen" ||
        events[1].ownerId !== TRANSFERRED_OWNER) {
      throw new Error("the old fencing token was not rejected or the exact owner transfer was not audited.");
    }
  } else if (expected.phase === "release") {
    if (active) throw new Error("completed acceptance reservation remains active after explicit release.");
    if (ops.join(",") !== "acquire,transfer,completed" ||
        events[1].fencingToken !== expected.fencingToken ||
        events[2].fencingToken !== expected.fencingToken ||
        events[2].ownerId !== TRANSFERRED_OWNER ||
        events[2].checkpointSha !== expected.checkpointSha) {
      throw new Error("release audit must preserve exact transfer, token, checkpoint, and terminal ordering.");
    }
  } else {
    throw new Error("unsupported live acceptance phase.");
  }

  if (events.some(event => ["renew", "takeover", "heartbeat", "expire"].includes(event.operation))) {
    throw new Error("legacy expiry lifecycle events must never appear in durable reservation acceptance.");
  }
  return true;
}

function prepare(env = process.env) {
  const request = buildAcceptanceRequest({
    sourceSha: env.SOURCE_SHA,
    targetBranchSha: env.TARGET_BRANCH_SHA,
    ownerId: env.REPOSITORY_OWNER,
    acceptanceId: env.ACCEPTANCE_ID
  });
  const checkpoint = buildInitialCheckpoint({
    sourceSha: env.SOURCE_SHA,
    targetBranchSha: env.TARGET_BRANCH_SHA
  });
  if (request.ownerId !== "afthen") throw new Error("live acceptance is restricted to the repository owner identity.");
  const values = {
    request_json: JSON.stringify(request),
    checkpoint_json: JSON.stringify(checkpoint),
    reservation_id: reservationIdForTask(request.taskId),
    task_id: request.taskId,
    expected_checkpoint_sha: checkpoint.checkpointSha
  };
  if (env.GITHUB_OUTPUT) {
    fs.appendFileSync(env.GITHUB_OUTPUT, Object.entries(values).map(([key, value]) => key + "=" + value).join("\n") + "\n");
  }
  return values;
}

if (require.main === module) {
  try {
    if (process.argv[2] !== "prepare") throw new Error("supported command: prepare");
    prepare();
  } catch (error) {
    process.stderr.write(String(error.message || error) + "\n");
    process.exitCode = 1;
  }
}

module.exports = {
  TASK_ID_PREFIX, TASK_ID, TEST_RESOURCE, resourceForAcceptance, BRANCH, TRANSFERRED_OWNER,
  taskIdForAcceptance,
  buildAcceptanceRequest, buildInitialCheckpoint, reservationIdForTask,
  verifyLiveAcceptanceState, prepare
};
