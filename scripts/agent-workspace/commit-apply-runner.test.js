"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const lease = require("../agent-lease-registry");
const { parseTaskMetadata, assertActiveLease, safeExtractArchive } = require("./commit-apply-runner");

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
