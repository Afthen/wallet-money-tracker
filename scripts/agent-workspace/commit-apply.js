"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const lease = require("../agent-lease-registry");
const { verifyArtifact } = require("./verify-artifact");
const { isPosixRelativePath } = require("../structured-text");

function object(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(name + " must be an object.");
  return value;
}
function sha(value, name) {
  if (typeof value !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)) throw new Error(name + " must be an exact Git commit SHA.");
  return value.toLowerCase();
}
function iso(value, name) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(name + " must be a valid timestamp.");
  const normalized = new Date(value).toISOString();
  if (normalized !== value) throw new Error(name + " must be a canonical UTC ISO timestamp.");
  return normalized;
}
function sortedUnique(values, name) {
  if (!Array.isArray(values) || values.some(value => typeof value !== "string" || !value)) throw new Error(name + " must be an array of non-empty strings.");
  const sorted = [...values].sort();
  if (new Set(sorted).size !== sorted.length) throw new Error(name + " must be unique.");
  return sorted;
}
function readJson(root, name) {
  const target = path.join(root, name);
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(name + " must be a regular artifact file.");
  return JSON.parse(fs.readFileSync(target, "utf8"));
}
function parsePatchPaths(patch) {
  if (typeof patch !== "string" || !patch || patch.length > 2 * 1024 * 1024) throw new Error("workspace.patch is missing or exceeds its limit.");
  const paths = [];
  const pattern = /^diff --git a\/(.+) b\/(.+)$/gm;
  let match;
  while ((match = pattern.exec(patch)) !== null) {
    if (match[1] !== match[2] || !isPosixRelativePath(match[1], 240) || match[1].startsWith('"') || match[1].includes("\\") || match[1].includes("\0")) {
      throw new Error("renames, quoted paths, and non-canonical patch paths are not accepted.");
    }
    paths.push(match[1]);
  }
  if (!paths.length) throw new Error("workspace.patch contains no file changes.");
  return sortedUnique(paths, "patch paths");
}
function sameArray(left, right) { return JSON.stringify(left) === JSON.stringify(right); }
function trailer(message, name) {
  const found = message.split(/\r?\n/).filter(line => line.startsWith(name + ": "));
  if (found.length !== 1) throw new Error("commit must contain exactly one " + name + " trailer.");
  return found[0].slice(name.length + 2);
}
function validateCommitMessage(message, identity, timestamp) {
  if (trailer(message, "Task-Id") !== identity.taskId || trailer(message, "Execution-Id") !== identity.executionId ||
      trailer(message, "Event-Id") !== identity.eventId || trailer(message, "Run-Id") !== identity.runId ||
      trailer(message, "Occurred-At") !== timestamp) throw new Error("commit trailers do not match the planned source event.");
  return true;
}
function verifyCreatedCommit(plan, commit) {
  object(commit, "created commit");
  if (commit.branch !== plan.branch || sha(commit.sha, "created commit sha") !== plan.expectedCommitSha ||
      !Array.isArray(commit.parentShas) || !sameArray(commit.parentShas, [plan.parentSha]) ||
      iso(commit.committerDate, "created commit committerDate") !== plan.commitTimestamp ||
      sha(commit.treeSha, "created commit tree") !== plan.expectedTreeSha) {
    throw new Error("created commit does not match the exact branch, parent, or source-native timestamp.");
  }
  if (!sameArray(sortedUnique(commit.paths, "created commit paths"), plan.paths)) throw new Error("created commit paths differ from the verified patch.");
  validateCommitMessage(commit.message, plan.identity, plan.commitTimestamp);
  return true;
}
function assertReleaseAllowed({ writerStatus, writerConclusion, leaseActive }) {
  if (writerStatus !== "completed" || !["success", "failure", "cancelled", "timed_out"].includes(writerConclusion) || leaseActive !== true) {
    throw new Error("lease release is allowed only after the commit-apply writer is terminal while the exact lease is still active.");
  }
  return true;
}
function validateExecution(request, result, checkpoint, leaseEntry, task) {
  const reqExec = object(request.execution, "request.execution");
  const resultExec = object(result.execution, "result.execution");
  const checkpointExec = object(checkpoint.execution, "checkpoint.execution");
  const executionId = reqExec.executionId, eventId = reqExec.eventId, runId = String(reqExec.runId ?? "");
  if (!executionId || !eventId || !/^\d+$/.test(runId)) throw new Error("request execution identity is incomplete.");
  for (const [label, value] of [["result", resultExec], ["checkpoint", checkpointExec]]) {
    if (value.executionId !== executionId || value.eventId !== eventId || String(value.runId) !== runId || value.occurredAt !== reqExec.occurredAt) {
      throw new Error(label + " execution identity differs from the request.");
    }
  }
  if (leaseEntry.executionId !== executionId || String(leaseEntry.workflowRunId) !== runId || leaseEntry.taskId !== "issue-" + task.issue) {
    throw new Error("active lease execution/task identity differs from the artifact.");
  }
  if (request.taskId !== result.taskId || checkpoint.taskId !== result.taskId) throw new Error("request, result, and checkpoint task profiles differ.");
  return { executionId, eventId, runId };
}
async function buildCommitPlan(input) {
  object(input, "commit-apply input");
  const task = object(input.task, "task");
  if (task.issueState !== "open" || task.readiness !== "active") throw new Error("closed, queued, or blocked tasks cannot be committed.");
  if (!Number.isSafeInteger(task.issue) || task.issue < 1) throw new Error("task issue number is invalid.");
  const branch = lease.normalizeBranch(task.branch);
  if (branch === "refs/heads/main" || branch === "refs/heads/agent-leases") throw new Error("commit-apply refuses the default branch and lease registry branch.");
  const writeSet = sortedUnique(task.writeSet, "task writeSet");
  if (!writeSet.length) throw new Error("commit-apply requires a non-empty reserved write set.");
  const sharedResources = sortedUnique(task.sharedResources || [], "task sharedResources");
  const taskCheckpoint = object(task.checkpoint, "task checkpoint");
  if (taskCheckpoint.branch !== branch && taskCheckpoint.branch !== branch.slice("refs/heads/".length)) throw new Error("task checkpoint branch differs from the exact task branch.");
  const registry = lease.validateRegistry(input.leaseRegistry);
  if (typeof input.leaseId !== "string" || !input.leaseId || !Number.isSafeInteger(input.fencingToken) || input.fencingToken < 1) {
    throw new Error("exact lease ID and positive fencing token are required.");
  }
  const active = registry.activeLeases.filter(item => item.leaseId === input.leaseId);
  if (active.length !== 1) throw new Error("exact active lease is missing or duplicated.");
  const leaseEntry = active[0];
  if (leaseEntry.fencingToken !== input.fencingToken || leaseEntry.branch !== branch ||
      !sameArray(leaseEntry.writeSet, writeSet) || !sameArray(leaseEntry.sharedResources, sharedResources)) {
    throw new Error("active lease token, branch, write set, or shared resources differ from the task checkpoint.");
  }
  const now = iso(input.now, "now");
  if (Date.parse(leaseEntry.expiresAt) <= Date.parse(now)) throw new Error("active lease is expired.");
  if (!Object.hasOwn(leaseEntry, "targetBranchSha")) throw new Error("active lease is missing the separately captured targetBranchSha.");
  const targetBranchSha = sha(leaseEntry.targetBranchSha, "lease targetBranchSha");

  const artifact = await verifyArtifact({ artifactDirectory: input.artifactDirectory, archivePath: input.archivePath, expectedArchiveSha256: input.expectedArchiveSha256 });
  const root = path.resolve(input.artifactDirectory);
  const request = readJson(root, "request.json"), result = readJson(root, "result.json"), checkpoint = readJson(root, "checkpoint.json");
  if (request.status !== "accepted" || result.status !== "success" || checkpoint.status !== "success") throw new Error("only a fully successful accepted workspace artifact may be committed.");
  if (request.requestId !== result.requestId || result.requestId !== checkpoint.requestId || result.taskId !== checkpoint.taskId) {
    throw new Error("request, result, and checkpoint correlation IDs differ.");
  }
  const sourceSha = sha(request.commitSha, "request commitSha");
  if (sha(taskCheckpoint.base, "task checkpoint base") !== sourceSha) throw new Error("task checkpoint base differs from the artifact sourceSha.");
  if (sha(result.requestedCommitSha, "result requestedCommitSha") !== sourceSha ||
      sha(result.checkedOutCommitSha, "result checkedOutCommitSha") !== sourceSha ||
      sha(checkpoint.requestedCommitSha, "checkpoint requestedCommitSha") !== sourceSha ||
      sha(checkpoint.checkedOutCommitSha, "checkpoint checkedOutCommitSha") !== sourceSha ||
      sha(leaseEntry.sourceSha, "lease sourceSha") !== sourceSha) throw new Error("sourceSha differs across request, result, checkpoint, or lease.");
  const resultBytes = fs.readFileSync(path.join(root, "result.json"));
  if (checkpoint.result?.path !== "result.json" || checkpoint.result.sha256 !== crypto.createHash("sha256").update(resultBytes).digest("hex") ||
      checkpoint.result.size !== resultBytes.length) throw new Error("checkpoint does not bind the exact finalized result bytes.");
  const identity = validateExecution(request, result, checkpoint, leaseEntry, task);
  const commitEventId = input.commitEventId;
  if (typeof commitEventId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(commitEventId) || commitEventId === identity.eventId) {
    throw new Error("a distinct valid commit eventId is required.");
  }
  const expectedTreeSha = sha(input.expectedTreeSha, "expectedTreeSha");
  const resultPaths = sortedUnique(result.changedPaths, "result.changedPaths");
  const patch = fs.readFileSync(path.join(root, "workspace.patch"), "utf8");
  const patchPaths = parsePatchPaths(patch);
  if (!sameArray(resultPaths, patchPaths)) throw new Error("result changedPaths differ from workspace.patch.");
  if (resultPaths.some(value => !writeSet.includes(value))) throw new Error("workspace patch expands beyond the exact reserved write set.");
  const requestPaths = sortedUnique(request.files.map(file => file.path), "request file paths");
  if (requestPaths.some(value => !writeSet.includes(value))) throw new Error("request file operations expand beyond the exact reserved write set.");
  const targetRef = object(input.targetRef, "targetRef");
  if (targetRef.ref !== branch) throw new Error("target ref differs from the exact task branch.");
  const currentTargetSha = sha(targetRef.sha, "current target ref SHA");
  const commitTimestamp = iso(input.commitTimestamp, "commitTimestamp");
  const message = [
    "Apply verified workspace patch for issue #" + task.issue, "",
    "Task-Id: issue-" + task.issue, "Execution-Id: " + identity.executionId,
    "Event-Id: " + commitEventId, "Run-Id: " + identity.runId, "Occurred-At: " + commitTimestamp
  ].join("\n");
  const planIdentity = { taskId: "issue-" + task.issue, executionId: identity.executionId, eventId: commitEventId, runId: identity.runId };
  if (input.existingCommit) {
    const existing = object(input.existingCommit, "existingCommit");
    if (existing.eventId !== commitEventId) throw new Error("idempotency lookup returned a different commit Event-Id.");
    if (existing.branch !== branch || sha(existing.parentSha, "existing commit parent") !== targetBranchSha ||
        iso(existing.committerDate, "existing commit committerDate") !== commitTimestamp ||
        sha(existing.treeSha, "existing commit tree") !== expectedTreeSha ||
        !sameArray(sortedUnique(existing.paths, "existing commit paths"), resultPaths) ||
        currentTargetSha !== sha(existing.sha, "existing commit sha")) throw new Error("existing Event-Id commit differs from the exact plan or is no longer the target branch head.");
    validateCommitMessage(existing.message, planIdentity, commitTimestamp);
    return { action: "already-applied", branch, commitSha: existing.sha, eventId: commitEventId, treeSha: existing.treeSha, identity: planIdentity, artifact };
  }
  if (currentTargetSha !== targetBranchSha) throw new Error("target branch moved; a fresh task run is required.");
  return {
    action: "apply", branch, parentSha: targetBranchSha, sourceSha, targetBranchSha,
    expectedHeadSha: targetBranchSha, expectedTreeSha, paths: resultPaths, patch, commitTimestamp, message,
    identity: planIdentity, artifact, updateStrategy: "fast-forward-only"
  };
}
module.exports = { parsePatchPaths, validateCommitMessage, buildCommitPlan, verifyCreatedCommit, assertReleaseAllowed };
