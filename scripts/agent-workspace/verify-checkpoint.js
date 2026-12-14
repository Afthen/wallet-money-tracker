"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { validateEventMetadata } = require("../agent-event-metadata");

function sha256(bytes) { return crypto.createHash("sha256").update(bytes).digest("hex"); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function safeRelative(value) {
  if (typeof value !== "string" || !value || value.startsWith("/") || value.includes("\\") ||
      value.includes("\0") || value.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Verifier rejected an unsafe artifact path.");
  }
  return value;
}
function fileDigest(root, relative) {
  const absoluteRoot = path.resolve(root);
  const target = path.resolve(absoluteRoot, ...safeRelative(relative).split("/"));
  const rel = path.relative(absoluteRoot, target);
  if (!rel || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) throw new Error("Verifier rejected an escaped artifact path.");
  let cursor = absoluteRoot;
  for (const segment of rel.split(path.sep)) {
    cursor = path.join(cursor, segment);
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink()) throw new Error("Verifier rejected a symbolic link: " + relative);
  }
  const stat = fs.lstatSync(target);
  if (!stat.isFile()) throw new Error("Verifier expected a regular artifact file: " + relative);
  const bytes = fs.readFileSync(target);
  return { path: relative, size: bytes.length, sha256: sha256(bytes) };
}
function inventory(root) {
  const found = [];
  function walk(directory, prefix) {
    for (const name of fs.readdirSync(directory).sort()) {
      const absolute = path.join(directory, name);
      const relative = prefix ? prefix + "/" + name : name;
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) throw new Error("Verifier rejected a symlink in the artifact inventory.");
      if (stat.isDirectory()) walk(absolute, relative);
      else if (stat.isFile() && relative !== "SHA256SUMS.json") found.push(fileDigest(root, relative));
      else if (!stat.isFile()) throw new Error("Verifier rejected a non-regular artifact.");
    }
  }
  walk(root, "");
  return found.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}
function verifyCheckpoint(requestPath, outputDir) {
  const result = readJson(path.join(outputDir, "result.json"));
  const checkpoint = readJson(path.join(outputDir, "checkpoint.json"));
  const manifest = readJson(path.join(outputDir, "SHA256SUMS.json"));
  if (!manifest || manifest.schemaVersion !== 1 || manifest.algorithm !== "sha256" || !Array.isArray(manifest.files)) {
    throw new Error("Artifact integrity manifest is malformed.");
  }
  const actual = inventory(outputDir);
  const expected = manifest.files.map(entry => ({ path: entry.path, size: entry.size, sha256: entry.sha256 }));
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("Artifact inventory or digest differs from the independent manifest.");
  const request = requestPath && fs.existsSync(requestPath) ? readJson(requestPath) : null;
  const resultDigest = fileDigest(outputDir, "result.json");
  if (!checkpoint || checkpoint.schemaVersion !== 1 || checkpoint.result.path !== "result.json" ||
      checkpoint.result.sha256 !== resultDigest.sha256 || checkpoint.result.size !== resultDigest.size) {
    throw new Error("Checkpoint does not identify the exact result artifact.");
  }
  if (checkpoint.status !== result.status || !Array.isArray(checkpoint.artifacts) ||
      JSON.stringify(checkpoint.changedPaths) !== JSON.stringify(result.changedPaths || [])) {
    throw new Error("Checkpoint state differs from the execution result.");
  }
  if (result.execution) validateEventMetadata(result.execution, { requireRunIdField: true });
  if (checkpoint.execution) validateEventMetadata(checkpoint.execution, { requireRunIdField: true });
  const declared = (result.artifacts || []).slice().sort();
  const checkpointPaths = checkpoint.artifacts.map(entry => entry.path).sort();
  if (!declared.every(relative => checkpointPaths.includes(relative))) throw new Error("Checkpoint omits an artifact declared by the execution result.");
  const manifestCheckpointPaths = expected.map(entry => entry.path).filter(relative => relative !== "result.json" && relative !== "checkpoint.json").sort();
  if (JSON.stringify(manifestCheckpointPaths) !== JSON.stringify(checkpointPaths)) throw new Error("Checkpoint does not cover the complete manifest inventory.");
  for (const entry of checkpoint.artifacts) {
    const actualEntry = fileDigest(outputDir, entry.path);
    if (actualEntry.size !== entry.size || actualEntry.sha256 !== entry.sha256) {
      throw new Error("Checkpoint artifact digest mismatch: " + entry.path);
    }
  }
  if (request && request.status !== "rejected") {
    if (!request.execution || request.requestId !== checkpoint.requestId ||
        request.taskId !== checkpoint.taskId || request.commitSha !== checkpoint.requestedCommitSha ||
        JSON.stringify(request.execution) !== JSON.stringify(checkpoint.execution) ||
        result.requestId !== request.requestId || result.taskId !== request.taskId ||
        JSON.stringify(result.execution) !== JSON.stringify(request.execution) ||
        result.requestedCommitSha !== request.commitSha) {
      throw new Error("Checkpoint, request, and result identities or source SHAs disagree.");
    }
    if (checkpoint.requestSha256 !== sha256(fs.readFileSync(requestPath))) {
      throw new Error("Checkpoint request digest mismatch.");
    }
    if (!checkpoint.execution || checkpoint.execution.taskId!==checkpoint.taskId ||
        typeof checkpoint.execution.executionId!=="string" || typeof checkpoint.execution.eventId!=="string" ||
        typeof checkpoint.execution.occurredAt!=="string" ||
        !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z$/.test(checkpoint.execution.occurredAt) ||
        !Number.isFinite(Date.parse(checkpoint.execution.occurredAt)) ||
        (checkpoint.execution.runId!==null && (typeof checkpoint.execution.runId!=="string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(checkpoint.execution.runId))) ||
        checkpoint.execution.iteration > checkpoint.execution.maxIterations ||
        (checkpoint.execution.iteration > 1 && (!checkpoint.execution.parentExecutionId || !checkpoint.execution.parentCheckpointSha256)) ||
        !Number.isFinite(Date.parse(checkpoint.createdAt)) ||
        !Number.isFinite(Date.parse(checkpoint.startedAt)) ||
        !Number.isFinite(Date.parse(checkpoint.finishedAt)) ||
        Date.parse(checkpoint.finishedAt) < Date.parse(checkpoint.startedAt) ||
        Date.parse(checkpoint.createdAt) < Date.parse(checkpoint.finishedAt)) {
      throw new Error("Checkpoint iteration ancestry or timestamp chronology is invalid.");
    }
    const loggedBytes = (result.commands || []).reduce((total, command) => total + (Number.isInteger(command.logBytes) ? command.logBytes : 0), 0);
    if (loggedBytes > request.execution.outputBudgetBytes ||
        (result.changedPaths || []).length > request.execution.fileBudget) {
      throw new Error("Execution result exceeds its declared output or file budget.");
    }
  } else if (result.status !== "rejected" || checkpoint.status !== "rejected" ||
      !result.execution || JSON.stringify(result.execution) !== JSON.stringify(checkpoint.execution) ||
      typeof result.execution.taskId!=="string" || typeof result.execution.executionId!=="string" ||
      typeof result.execution.eventId!=="string" || typeof result.execution.occurredAt!=="string" ||
      !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z$/.test(result.execution.occurredAt) ||
      !Number.isFinite(Date.parse(result.execution.occurredAt)) ||
      (result.execution.runId!==null && (typeof result.execution.runId!=="string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(result.execution.runId)))) {
    throw new Error("Only a rejected request may lack a normalized request checkpoint, and its event identity must remain bound.");
  }
  if (result.status === "success" && result.checkedOutCommitSha !== result.requestedCommitSha) {
    throw new Error("Successful result does not match the exact requested source SHA.");
  }
  if (typeof checkpoint.nextAction !== "string" || !checkpoint.nextAction.trim()) {
    throw new Error("Checkpoint must identify a concrete next action.");
  }
  return { valid: true, status: checkpoint.status, checkpointId: checkpoint.checkpointId, artifactCount: actual.length };
}
if (require.main === module) {
  try {
    const result = verifyCheckpoint(process.env.AGENT_WORKSPACE_REQUEST, process.env.AGENT_WORKSPACE_OUTPUT);
    process.stdout.write("Independently verified checkpoint " + result.checkpointId + " (" + result.status + ", " + result.artifactCount + " files).\n");
  } catch (error) {
    process.stderr.write(String(error.message || error) + "\n");
    process.exitCode = 1;
  }
}
module.exports = { verifyCheckpoint, inventory, fileDigest };
