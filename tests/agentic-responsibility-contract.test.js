"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = relative => fs.readFileSync(path.join(root, relative), "utf8");

test("Level 1 responsibility matrix covers judgment, enforcement, human gates and current gaps", () => {
  const matrix = read("docs/agentic-responsibility-matrix.md");
  for (const term of [
    "Agent-owned", "System-owned", "Human-gated", "Hybrid",
    "Request authoring", "Authorization", "Identity and event bookkeeping",
    "Dispatch and retry", "Workspace and execution", "Diagnosis and iteration",
    "Deterministic verification", "Artifact trust", "Write ownership and concurrency",
    "PR and integration", "Lifecycle and recovery",
    "#416", "#379", "#403", "#417", "#419", "#426"
  ]) assert.ok(matrix.includes(term), "responsibility matrix must cover " + term);

  assert.match(matrix, /#416[\s\S]*?Implemented and merged/);
  assert.match(matrix, /#379[\s\S]*?Implemented in/);
  assert.match(matrix, /#403[\s\S]*?Not implemented/);
  assert.match(matrix, /#417[\s\S]*?must extend/);
  assert.doesNotMatch(matrix, /#416[^\n]*\|[^\n]*Owner/);
  assert.doesNotMatch(matrix, /#379[^\n]*\|[^\n]*Owner/);
});

test("dispatch serialization and authorization are enforced by the workflow", () => {
  const workflow = read(".github/workflows/agent-workspace.yml");
  assert.match(workflow, /permissions:\s*\n\s*contents:\s*read\s*\n\s*issues:\s*read/);
  assert.match(workflow, /group:\s*agent-workspace-\$\{\{\s*github\.event\.issue\.id\s*\|\|\s*github\.run_id\s*\}\}/);
  assert.match(workflow, /cancel-in-progress:\s*false/);
  assert.match(workflow, /github\.actor\s*==\s*github\.repository_owner/);
});

test("request controller rejects caller-manufactured identity and enforces bounded scope", () => {
  const request = read("scripts/agent-workspace/request.js");
  assert.match(request, /event time is read from GitHub/);
  assert.match(request, /controller-owned/);
  const matrix = read("docs/agentic-responsibility-matrix.md");
  assert.match(matrix, /read source-native event time directly from GitHub records/);
  assert.doesNotMatch(matrix, /Generate execution\/event IDs, source-native event time/);
  assert.match(request, /assertAuthorizedActor\(env\.ISSUE_USER,env\.REPOSITORY_OWNER\)/);
  assert.match(request, /validateFilePath/);
  assert.match(request, /fileBudget/);
});

test("task executor runs only registered fixed npm scripts without a shell", () => {
  const executor = read("scripts/agent-workspace/execute.js");
  assert.match(executor, /definitions\.tasks\s*&&\s*definitions\.tasks\[taskId\]/);
  assert.match(executor, /command\.argv\[0\]\s*!==\s*"npm"/);
  assert.match(executor, /command\.argv\[1\]\s*!==\s*"run"/);
  assert.match(executor, /shell:\s*false/);
  assert.match(executor, /timeBudgetSeconds/);
});

test("checkpoint and artifact evidence have independent verification paths", () => {
  const workflow = read(".github/workflows/agent-workspace.yml");
  const checkpointVerifier = read("scripts/agent-workspace/verify-checkpoint.js");
  const artifactVerifier = read("scripts/agent-workspace/verify-artifact.js");
  assert.match(workflow, /verify-checkpoint\.js/);
  assert.match(checkpointVerifier, /identities or source SHAs disagree/);
  assert.match(checkpointVerifier, /independent manifest/);
  assert.match(artifactVerifier, /GitHub artifact API digest/);
  assert.match(artifactVerifier, /symbolic link/);
});

test("task graph validator owns dependency, write-set and integration-queue invariants", () => {
  const validator = read("scripts/validate-agent-task-graph.js");
  assert.match(validator, /function validateIntegrationQueue/);
  assert.match(validator, /pathsOverlap/);
  assert.match(validator, /requiredChecks/);
  assert.match(validator, /write set/);
});
