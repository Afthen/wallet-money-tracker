"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const workflow = fs.readFileSync(path.resolve(__dirname, "../.github/workflows/agent-main-authority.yml"), "utf8");

test("main authority is owner-triggered from trusted main only", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main' && github\.actor == github\.repository_owner/);
  assert.doesNotMatch(workflow, /^\s{2}(push|pull_request|schedule|workflow_run):/m);
  assert.match(workflow, /cancel-in-progress: false/);
});

test("production kill switch prevents candidate resolution and write job startup", () => {
  assert.match(workflow, /AGENT_MAIN_WRITE_ENABLED/);
  assert.match(workflow, /process\.env\.AGENT_MAIN_WRITE_ENABLED === "true"/);
  assert.match(workflow, /needs\.preflight\.outputs\.enabled == 'true'/);
  assert.match(workflow, /No task lookup or write job will run/);
});

test("only the isolated final integration job receives contents write", () => {
  const writeBlocks = [...workflow.matchAll(/^  ([a-z_]+):[\s\S]*?^    permissions:\n((?:      .*\n)+)/gm)]
    .map(match => ({ job: match[1], permissions: match[2] }))
    .filter(item => item.permissions.includes("contents: write"));
  assert.deepEqual(writeBlocks.map(item => item.job), ["integrate"]);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /checks: read/);
  assert.match(workflow, /pull-requests: read/);
  assert.doesNotMatch(workflow, /id-token:\s*write|secrets:\s*write|pull-requests:\s*write|issues:\s*write/);
});

test("candidate validation binds exact reservation, complete write set, ancestry, and exact-head checks", () => {
  for (const required of [
    "agent-reservations", "reservationRegistry.validateRegistry(registry)", "reservationId", "fencingToken", "checkpointSha", "targetBranchSha !== expectedMainSha", "integration PR must be an open same-repository PR against main", "pull.head?.repo?.full_name !== owner + \"/\" + repo", "unresolved review threads",
    "JSON.stringify(taskPaths) !== JSON.stringify(reservedPaths)",
    "JSON.stringify(taskResources) !== JSON.stringify(reservedResources)",
    "merge_base_commit?.sha !== expectedMainSha",
    "Regression tests", "Agent task graph audit", "Branch lifecycle audit", "Deterministic UI quality",
    "protectedPath(path)", "file.previous_filename", "candidate diff exceeds the complete-file API bound"
  ]) assert.ok(workflow.includes(required), "missing workflow invariant: " + required);
});

test("final integration revalidates main, task branch, reservation, checks, and paths before non-force update", () => {
  assert.match(workflow, /main\.object\.sha !== expectedMainSha/);
  assert.ok(workflow.includes("vars.AGENT_MAIN_WRITE_ENABLED == 'true'"));
  assert.ok(workflow.includes('process.env.AGENT_MAIN_WRITE_ENABLED !== "true"'));
  assert.match(workflow, /branch\.object\.sha !== candidateSha/);
  assert.match(workflow, /String\(reservation\.fencingToken\) !== process\.env\.FENCING_TOKEN/);
  assert.match(workflow, /reservation\.sourceSha !== task\.checkpoint\?\.base/);
  assert.match(workflow, /pull\.head\?\.ref !== process\.env\.TASK_BRANCH\.slice\(11\)/);
  assert.match(workflow, /updateRef\(\{ owner, repo, ref: "heads\/main", sha: candidateSha, force: false \}\)/);
  assert.match(workflow, /verifiedMain\.object\.sha !== candidateSha/);
});
