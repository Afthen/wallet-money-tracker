"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function digestFile(file) {
  const bytes = fs.readFileSync(file);
  return { size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
}
function safeFile(root, relative) {
  if (typeof relative !== "string" || !relative || relative.startsWith("/") ||
      relative.includes("\\") || relative.includes("\0") ||
      relative.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Checkpoint artifact path is unsafe.");
  }
  const absoluteRoot = path.resolve(root);
  const target = path.resolve(absoluteRoot, ...relative.split("/"));
  const inside = path.relative(absoluteRoot, target);
  if (!inside || inside.startsWith(".." + path.sep) || path.isAbsolute(inside)) {
    throw new Error("Checkpoint artifact escaped the output directory.");
  }
  let current = absoluteRoot;
  for (const segment of relative.split("/")) {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error("Checkpoint artifact contains a symbolic link.");
  }
  if (!fs.lstatSync(target).isFile()) throw new Error("Checkpoint artifact is not a regular file.");
  return target;
}
function createCheckpoint(requestPath, outputDir) {
  const resultPath = path.join(outputDir, "result.json");
  const result = JSON.parse(fs.readFileSync(resultPath, "utf8"));
  const resultDigest = digestFile(resultPath);
  const now = new Date().toISOString();
  let request = null;
  if (requestPath && fs.existsSync(requestPath)) request = JSON.parse(fs.readFileSync(requestPath, "utf8"));
  const execution = request && request.execution || result.execution || null;
  const artifacts = [];
  function collect(directory, prefix) {
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix ? prefix + "/" + name : name;
      if (relative === "checkpoint.json" || relative === "SHA256SUMS.json" || relative === "result.json") continue;
      const target = path.join(directory, name);
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink()) throw new Error("Checkpoint output inventory contains a symbolic link.");
      if (stat.isDirectory()) collect(target, relative);
      else if (stat.isFile()) artifacts.push({ path: relative, ...digestFile(safeFile(outputDir, relative)) });
      else throw new Error("Checkpoint output inventory contains a non-regular file.");
    }
  }
  collect(outputDir, "");
  const declaredArtifacts = Array.isArray(result.artifacts) ? result.artifacts : [];
  for (const relative of declaredArtifacts) {
    if (!artifacts.some(entry => entry.path === relative)) throw new Error("Result declares an artifact missing from the checkpoint inventory: " + relative);
  }
  artifacts.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const rejected = result.status === "rejected" || !request;
  const checkpoint = {
    schemaVersion: 1,
    checkpointId: execution ? execution.executionId + "-checkpoint" : "rejected-" + resultDigest.sha256.slice(0, 20),
    status: rejected ? "rejected" : result.status,
    createdAt: now,
    requestId: request && request.requestId || result.requestId || null,
    taskId: request && request.taskId || result.taskId || null,
    execution,
    requestSha256: request ? crypto.createHash("sha256").update(fs.readFileSync(requestPath)).digest("hex") : null,
    requestedCommitSha: request && request.commitSha || result.requestedCommitSha || null,
    checkedOutCommitSha: result.checkedOutCommitSha || null,
    candidateTreeSha: result.candidateTreeSha || null,
    controllerCommitSha: result.controllerCommitSha || null,
    startedAt: result.startedAt || null,
    finishedAt: result.finishedAt || now,
    durationMs: Number.isInteger(result.durationMs) ? result.durationMs : 0,
    commands: (Array.isArray(result.commands) ? result.commands : []).map(command => ({
      id: command.id,
      exitCode: command.exitCode,
      durationMs: command.durationMs,
      logFile: command.logFile
    })),
    changedPaths: Array.isArray(result.changedPaths) ? result.changedPaths : [],
    artifacts,
    result: { path: "result.json", ...resultDigest },
    errors: Array.isArray(result.errors) ? result.errors : [],
    limitations: Array.isArray(result.limitations) ? result.limitations : [],
    nextAction: rejected
      ? "Correct the rejected request or restore the missing normalized request, then submit a new uniquely identified execution."
      : result.status === "success"
        ? "Inspect the patch, logs, and evidence independently; either integrate the verified result or submit the next bounded iteration with this execution as its causal parent."
        : "Inspect the failed command and evidence, preserve this checkpoint, then submit a corrected bounded iteration with this execution as its causal parent."
  };
  const target = path.join(outputDir, "checkpoint.json");
  const temporary = path.join(outputDir, ".checkpoint.json.tmp");
  fs.writeFileSync(temporary, JSON.stringify(checkpoint, null, 2) + "\n", { flag: "wx" });
  fs.renameSync(temporary, target);
  return checkpoint;
}
if (require.main === module) {
  try {
    const result = createCheckpoint(process.env.AGENT_WORKSPACE_REQUEST, process.env.AGENT_WORKSPACE_OUTPUT);
    process.stdout.write("Created durable checkpoint " + result.checkpointId + " (" + result.status + ").\n");
  } catch (error) {
    process.stderr.write(String(error.message || error) + "\n");
    process.exitCode = 1;
  }
}
module.exports = { createCheckpoint, digestFile, safeFile };
