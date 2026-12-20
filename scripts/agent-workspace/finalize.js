"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {createEventMetadata} = require("../agent-event-metadata");

function finalize(outputDir, outcomes) {
  const file = path.join(outputDir, "result.json");
  let result;
  try {
    result = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    result = {};
  }
  const now = new Date().toISOString();
  result.schemaVersion = 1;
  result.status = result.status === "rejected" ? "rejected" : result.status;
  const failed = Object.entries(outcomes)
    .filter(([, outcome]) => outcome === "failure")
    .map(([step]) => step);
  if (failed.length) {
    result.status = result.status === "rejected" ? "rejected" : "failure";
    result.errors = [...(Array.isArray(result.errors) ? result.errors : []),
      ...failed.map(step => "workflow step failed: " + step)];
  }
  if (result.status === "not_started" || !result.status) {
    result.status = "failure";
    result.errors = [...(Array.isArray(result.errors) ? result.errors : []), "execution did not start."];
  }
  if (!["success", "failure", "rejected"].includes(result.status)) result.status = "failure";
  for (const key of ["requestId", "taskId", "executionProfile", "requestedCommitSha", "checkedOutCommitSha", "candidateTreeSha", "controllerCommitSha"]) {
    if (result[key] === undefined) result[key] = null;
  }
  if (!result.execution && result.status==="failure") {
    const taskId=result.taskId||process.env.TASK_ID||(process.env.ISSUE_NUMBER?"issue-"+process.env.ISSUE_NUMBER:"workspace-dispatch");
    result.execution={...createEventMetadata(process.env,taskId),iteration:1,maxIterations:5,parentExecutionId:null,parentCheckpointSha256:null,timeBudgetSeconds:1800,outputBudgetBytes:5242880,fileBudget:20};
  }
  if (!result.runner || typeof result.runner !== "object") {
    result.runner = {os:process.env.RUNNER_OS || "unknown",nodeVersion:process.version};
  }
  if (!result.runner.os) result.runner.os = process.env.RUNNER_OS || "unknown";
  if (!result.runner.nodeVersion) result.runner.nodeVersion = process.version;
  if (!Number.isFinite(Date.parse(result.startedAt))) result.startedAt = now;
  if (!Number.isFinite(Date.parse(result.finishedAt))) result.finishedAt = now;
  if (!Number.isInteger(result.durationMs) || result.durationMs < 0) result.durationMs = 0;
  for (const key of ["commands", "changedPaths", "artifacts", "errors", "limitations"]) {
    if (!Array.isArray(result[key])) result[key] = [];
  }
  if (result.patchFile === undefined) result.patchFile = null;
  fs.writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
  return result;
}

if (require.main === module) {
  const env = process.env;
  const result = finalize(env.AGENT_WORKSPACE_OUTPUT, {
    controlCheckout:env.STEP_CONTROL_CHECKOUT,
    nodeSetup:env.STEP_NODE_SETUP,
    request:env.STEP_REQUEST,
    targetCheckout:env.STEP_TARGET_CHECKOUT,
    prepare:env.STEP_PREPARE,
    dependencies:env.STEP_DEPENDENCIES,
    aptSources:env.STEP_APT_SOURCES,
    uiTools:env.STEP_UI_TOOLS,
    browser:env.STEP_BROWSER,
    browserDependencies:env.STEP_BROWSER_DEPS,
    execute:env.STEP_EXECUTE
  });
  process.stdout.write("Final result: " + result.status + "\n");
}

module.exports = {finalize};
