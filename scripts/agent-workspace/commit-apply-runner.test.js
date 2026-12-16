"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const lease = require("../agent-lease-registry");
const { parseTaskMetadata, assertActiveLease, safeExtractArchive, buildPushArgs } = require("./commit-apply-runner");
const { createCommitIntent } = require("./create-commit-intent");

const SHA = "a".repeat(64);
function metadata() {
  return {
    schemaVersion: 1,
    issue: 508,
    readiness: "active",
    writeSet: ["scripts/agent-workspace/commit-apply.js"],
    checkpoint: { branch: "feat/508-lease-held-commit-apply", base: SHA }
  };
}
function issueBody(value = metadata()) {
  return "Task\n<!-- agent-task:v1 -->\n```json\n" + JSON.stringify(value, null, 2) + "\n```\n<!-- /agent-task:v1 -->";
}
function activeRegistry() {
  const request = lease.normalizeRequest({
    taskId: "issue-508", executionId: "exec-508-1", workflowRunId: "12345",
    branch: "feat/508-lease-held-commit-apply", sourceSha: SHA,
    targetBranchSha: "b".repeat(64),
    writeSet: ["scripts/agent-workspace/commit-apply.js"], sharedResources: []
  });
  const acquired = lease.acquire(lease.createEmptyRegistry("2026-12-16T13:00:00.000Z"), request, {
    now: "2026-12-16T13:00:00.000Z", ttlSeconds: 1800
  });
  return acquired;
}

test("parses exactly one versioned task metadata block", () => {
  assert.deepEqual(parseTaskMetadata(issueBody()), metadata());
  assert.throws(() => parseTaskMetadata("no metadata"), /exactly one/);
  assert.throws(() => parseTaskMetadata(issueBody() + issueBody()), /exactly one/);
  assert.throws(() => parseTaskMetadata(issueBody({ ...metadata(), schemaVersion: 2 })), /version 1/);
});

test("requires the exact active lease identity, reservation, fencing token and expiry", () => {
  const acquired = activeRegistry();
  const entry = acquired.lease;
  const input = {
    leaseId: entry.leaseId, fencingToken: entry.fencingToken, issue: 508,
    executionId: "exec-508-1", runId: "12345",
    branch: entry.branch, writeSet: entry.writeSet, now: "2026-12-16T13:10:00.000Z"
  };
  assert.equal(assertActiveLease(acquired.registry, input).leaseId, entry.leaseId);
  assert.throws(() => assertActiveLease(acquired.registry, { ...input, fencingToken: 2 }), /identity/);
  assert.throws(() => assertActiveLease(acquired.registry, { ...input, writeSet: ["docs/other.md"] }), /identity/);
  assert.throws(() => assertActiveLease(acquired.registry, { ...input, now: "2026-12-16T14:00:00.000Z" }), /identity/);
});

test("rejects traversal and absolute paths before extracting artifact ZIP", () => {
  const execute = (command, args) => {
    if (args[0] === "-Z") return "request.json\n../escape";
    throw new Error("extraction must not run for an unsafe archive");
  };
  assert.throws(() => safeExtractArchive("artifact.zip", "output", execute), /traversal|relative POSIX/);
  const absolute = (command, args) => args[0] === "-Z" ? "/tmp/escape" : "";
  assert.throws(() => safeExtractArchive("artifact.zip", "output", absolute), /absolute path/);
});

test("rejects symbolic links in artifact ZIP before extraction", () => {
  const execute = (command, args) => {
    if (args[0] === "-Z") return "request.json";
    if (args[0] === "-l") return "lrwxrwxrwx 1 runner runner 4 Dec 16 13:00 link -> /tmp";
    throw new Error("extraction must not run for a symlink archive");
  };
  assert.throws(() => safeExtractArchive("artifact.zip", "output", execute), /symbolic link/);
});

test("commit writer is separate, owner-gated and least-privilege; lease watcher waits for it", () => {
  const workflowPath = path.resolve(process.env.GITHUB_WORKSPACE || process.cwd(), ".github/workflows/agent-workspace.yml");
  const workflow = fs.readFileSync(workflowPath, "utf8");
  const jobHeaders = [...workflow.matchAll(/^  ([a-z_]+):\r?$/gm)];
  const writerIndex = jobHeaders.findIndex(match => match[1] === "commit_apply");
  assert.ok(writerIndex >= 0, "trusted commit_apply job must exist in the checked-out workflow");
  const writerStart = jobHeaders[writerIndex].index;
  const writerEnd = jobHeaders[writerIndex + 1]?.index ?? workflow.length;
  const writer = workflow.slice(writerStart, writerEnd);
  assert.match(writer, /name: Apply verified workspace commit/);
  assert.match(writer, /contents: write/);
  assert.match(writer, /actions: read/);
  assert.match(writer, /issues: read/);
  assert.doesNotMatch(writer, /pull-requests: write|id-token: write|deployments: write|secrets:/);
  assert.ok(writer.includes("github.actor == github.repository_owner"));
  assert.ok(writer.includes("needs.lease_acquire.outputs.acquired == 'true'"));
  assert.ok(writer.includes("needs.execute.result == 'success'"));
  assert.ok(writer.includes("vars.AGENT_COMMIT_APPLY_ENABLED == 'true'"), "production writer must remain opt-in until prerequisite acceptance");
  assert.ok(writer.includes("needs: [lease_preflight, lease_acquire, execute]"));
  const watchStart = workflow.indexOf("\n  lease_watch:");
  const watchEnd = workflow.indexOf("\n  commit_apply:", watchStart);
  const watch = workflow.slice(watchStart, watchEnd);
  assert.match(watch, /Apply verified workspace commit/);
  assert.match(watch, /Execute an isolated, bounded development task/);
  assert.match(watch, /operation: watch/);
  const global = workflow.slice(0, workflow.indexOf("\njobs:"));
  assert.match(global, /contents: read/);
  assert.doesNotMatch(global, /contents: write/);
});

test("commit writer uses an exact expected-old-SHA lease on the target ref", () => {
  const runner = fs.readFileSync(path.join(__dirname, "commit-apply-runner.js"), "utf8");
  const revalidate = runner.indexOf("assertActiveLease(latestRegistry");
  const refCheck = runner.indexOf("if (latestRef.object?.sha !== targetBranchSha)");
  const push = runner.indexOf("buildPushArgs(branch, commitSha, targetBranchSha)");
  assert.ok(revalidate >= 0 && refCheck > revalidate && push > refCheck);
  assert.ok(runner.includes("confirmedRef.object?.sha !== commitSha"));
  assert.deepEqual(buildPushArgs("feat/nested/task", "a".repeat(64), "b".repeat(64)), [
    "push", "origin", "--force-with-lease=refs/heads/feat/nested/task:" + "b".repeat(64),
    "a".repeat(64) + ":refs/heads/feat/nested/task"
  ]);
  assert.throws(() => buildPushArgs("feat/task", "bad", "b".repeat(64)), /exact commit and expected-old SHA/);
  assert.throws(() => buildPushArgs("main", "a".repeat(64), "b".repeat(64)), /protected/i);
});


test("commit event identity and timestamp are persisted deterministically before artifact upload", () => {
  const request = {
    status: "accepted",
    execution: { executionId: "exec-508-123-1", eventId: "evt-508-123-1", runId: "123" }
  };
  const result = { status: "success", finishedAt: "2026-12-16T14:00:00.987Z" };
  const first = createCommitIntent({ request, result, runId: "123", runAttempt: "1" });
  const retry = createCommitIntent({ request, result, runId: "123", runAttempt: "1" });
  assert.deepEqual(first, retry);
  assert.equal(first.commitEventId, "commit-123-1");
  assert.equal(first.sourceEventId, request.execution.eventId);
  assert.notEqual(first.commitEventId, first.sourceEventId);
  assert.equal(first.occurredAt, "2026-12-16T14:00:00.000Z");
  assert.throws(() => createCommitIntent({ request, result: { ...result, status: "failure" }, runId: "123", runAttempt: "1" }), /successful workspace execution/);
});
