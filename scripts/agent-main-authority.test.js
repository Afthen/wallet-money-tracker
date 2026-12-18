"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const authority = require("./agent-main-authority");
const sha = c => c.repeat(40);
const reservationRegistry = require("./agent-reservation-registry");
const taskId = "issue-482";
const ownerId = "afthen";
const branchName = "refs/heads/feat/482-durable-reservation-main-authority";
const writeSet = ["scripts/agent-main-authority.js", "scripts/agent-main-authority.test.js"];
const sharedResources = ["main target mutation gate"];
const sourceSha = sha("2"), expectedMainSha = sha("3"), candidateSha = sha("4");
const initialRegistry = reservationRegistry.createEmptyRegistry("2026-12-18T00:00:00.000Z");
const acquired = reservationRegistry.acquire(initialRegistry, {
  taskId, ownerId, branch: branchName, sourceSha, targetBranchSha: expectedMainSha, writeSet, sharedResources
}, { now: "2026-12-18T00:00:01.000Z", checkpoint: { sourceSha, checkpointSha: expectedMainSha } });
const resumed = reservationRegistry.resume(acquired.registry, acquired.reservation.reservationId, acquired.reservation.fencingToken, {
  sourceSha, expectedCheckpointSha: expectedMainSha, checkpointSha: candidateSha
}, { now: "2026-12-18T00:00:02.000Z" });
const reservation = resumed.reservation;
const base = {
  taskId, reservationId: reservation.reservationId, fencingToken: reservation.fencingToken,
  checkpointSha: candidateSha, sourceSha, expectedMainSha, candidateSha, writeSet, sharedResources
};
const task = { ownerId, branch: branchName, writeSet, sharedResources };
const registry = resumed.registry;
const checks = ["Regression tests", "Agent task graph audit", "Branch lifecycle audit", "Deterministic UI quality"]
  .map(name => ({ name, head_sha: base.candidateSha, status: "completed", conclusion: "success" }));

test("accepts an exact task reservation and successful checks on the exact candidate", () => {
  const result = authority.validateCandidate({ request: base, registry, task, changedPaths: base.writeSet, checks,
    requiredChecks: checks.map(x => x.name), mainSha: base.expectedMainSha, isAncestor: (a,b) => a===base.expectedMainSha && b===base.candidateSha });
  assert.equal(result.checkpoint.checkpointSha, base.candidateSha);
});
test("rejects stale fencing tokens, checkpoint identities, and target-main identity", () => {
  assert.throws(() => authority.validateLiveReservation({ ...base, fencingToken: 6 }, registry, task), /do not match/);
  assert.throws(() => authority.validateLiveReservation({ ...base, checkpointSha: sha("5") }, registry, task), /do not match/);
  assert.throws(() => authority.validateLiveReservation({ ...base, expectedMainSha: sha("9") }, registry, task), /do not match/);
});
test("rejects unreserved, ancestor-overlapping, and protected control-plane paths", () => {
  assert.throws(() => authority.assertReservedPaths(["src/other.js"], base.writeSet), /outside the durable reservation/);
  assert.throws(() => authority.assertReservedPaths(["scripts"], base.writeSet), /outside the durable reservation/);
  assert.throws(() => authority.assertReservedPaths([".github/workflows/evil.yml"], [".github/workflows/evil.yml"]), /protected/);
});
test("rejects stale main, non-descendant candidates, and missing exact-head checks", () => {
  const args = { request: base, registry, task, changedPaths: base.writeSet, checks, requiredChecks: checks.map(x=>x.name),
    mainSha: base.expectedMainSha, isAncestor: () => true };
  assert.throws(() => authority.validateCandidate({ ...args, mainSha: sha("9") }), /main moved/);
  assert.throws(() => authority.validateCandidate({ ...args, isAncestor: () => false }), /descendant/);
  assert.throws(() => authority.validateCandidate({ ...args, checks: checks.slice(1) }), /lacks successful exact-head checks/);
});
test("rejects checks from a different candidate SHA", () => {
  assert.throws(() => authority.validateChecks(checks.map(x=>({...x,head_sha:sha("9")})), base.candidateSha, checks.map(x=>x.name)), /exact-head/);
});

test("requires the task, request, and reservation to bind identical complete resource sets", () => {
  assert.throws(() => authority.validateLiveReservation({ ...base, writeSet: [base.writeSet[0]] }, registry, task), /exact same complete write set/);
  assert.throws(() => authority.validateLiveReservation(base, registry, { ...task, writeSet: [base.writeSet[0]] }), /exact same complete write set/);
  assert.throws(() => authority.validateLiveReservation(base, registry, { ...task, sharedResources: [] }), /exact same complete write set/);
});

test("rejects duplicate resources and non-canonical protected path components", () => {
  assert.throws(() => authority.validateRequest({ ...base, sharedResources: [...base.sharedResources, ...base.sharedResources] }), /duplicate resources/);
  assert.throws(() => authority.assertReservedPaths(["scripts/.git/config"], ["scripts"]), /invalid repository-relative path/);
});
