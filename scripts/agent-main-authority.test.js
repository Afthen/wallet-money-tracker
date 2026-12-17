"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const authority = require("./agent-main-authority");
const sha = c => c.repeat(40);
const base = {
  taskId: "issue-482", reservationId: "reservation-" + "a".repeat(32), fencingToken: 7,
  checkpointSha: sha("1"), sourceSha: sha("2"), expectedMainSha: sha("3"), candidateSha: sha("4"),
  writeSet: ["scripts/agent-main-authority.js", "scripts/agent-main-authority.test.js"], sharedResources: ["main target mutation gate"]
};
const task = { ownerId: "afthen", branch: "refs/heads/feat/482-durable-reservation-main-authority", writeSet: base.writeSet, sharedResources: base.sharedResources };
const reservation = { ...base, status: "active", ownerId: "afthen", branch: task.branch, sourceSha: base.sourceSha,
  checkpoint: { checkpointSha: base.checkpointSha }, writeSet: base.writeSet };
const registry = { schemaVersion: 1, reservations: [reservation] };
const checks = ["Regression tests", "Agent task graph audit", "Branch lifecycle audit", "Deterministic UI quality"]
  .map(name => ({ name, head_sha: base.candidateSha, status: "completed", conclusion: "success" }));

test("accepts an exact task reservation and successful checks on the exact candidate", () => {
  const result = authority.validateCandidate({ request: base, registry, task, changedPaths: base.writeSet, checks,
    requiredChecks: checks.map(x => x.name), mainSha: base.expectedMainSha, isAncestor: (a,b) => a===base.expectedMainSha && b===base.candidateSha });
  assert.equal(result.checkpoint.checkpointSha, base.candidateSha);
});
test("rejects stale fencing tokens and checkpoint identities", () => {
  assert.throws(() => authority.validateLiveReservation({ ...base, fencingToken: 6 }, registry, task), /do not match/);
  assert.throws(() => authority.validateLiveReservation({ ...base, checkpointSha: sha("5") }, registry, task), /do not match/);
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
