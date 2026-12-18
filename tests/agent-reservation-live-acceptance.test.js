"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const reservations = require("../scripts/agent-reservation-registry");
const acceptance = require("../scripts/agent-reservation-live-acceptance");

const sourceSha = "a".repeat(64);
const targetBranchSha = "b".repeat(64);
const now = "2026-12-18T00:00:00.000Z";
const request = (acceptanceId = "default") => acceptance.buildAcceptanceRequest({
  sourceSha, targetBranchSha, ownerId: "Afthen", acceptanceId
});
const checkpoint = () => acceptance.buildInitialCheckpoint({ sourceSha, targetBranchSha });

test("acceptance request is fixed, resource-only, task-owned, and has no session or expiry identity", () => {
  const value = request();
  assert.equal(value.taskId, acceptance.TASK_ID);
  assert.equal(value.ownerId, "afthen");
  assert.equal(value.branch, acceptance.BRANCH);
  assert.deepEqual(value.writeSet, []);
  assert.deepEqual(value.sharedResources, [acceptance.resourceForAcceptance("default")]);
  for (const key of ["executionId", "workflowRunId", "expiresAt", "renewedAt", "ttlSeconds", "agentId"]) {
    assert.equal(Object.hasOwn(value, key), false, key);
  }
});

test("separate-session resume preserves the original reservation and does not append an acquire event", () => {
  const first = reservations.acquire(reservations.createEmptyRegistry(now), request(), {
    now, checkpoint: checkpoint()
  });
  const second = reservations.acquire(first.registry, request(), {
    now: "2036-12-18T00:00:00.000Z", checkpoint: checkpoint()
  });
  assert.equal(second.resumed, true);
  assert.equal(second.reservation.reservationId, first.reservation.reservationId);
  assert.equal(second.reservation.fencingToken, first.reservation.fencingToken);
  assert.equal(second.registry.audit.length, 1);
  assert.equal(second.registry.audit[0].operation, "acquire");
  assert.equal(acceptance.verifyLiveAcceptanceState(second.registry, {
    phase: "resume", reservationId: first.reservation.reservationId, taskId: first.reservation.taskId,
    checkpointSha: targetBranchSha, fencingToken: 1
  }), true);
});

test("explicit transfer increments fencing and stale holder is rejected before release", () => {
  const first = reservations.acquire(reservations.createEmptyRegistry(now), request(), {
    now, checkpoint: checkpoint()
  });
  const moved = reservations.transfer(first.registry, first.reservation.reservationId, 1,
    acceptance.TRANSFERRED_OWNER,
    { ownerAuthorized: true, expectedCheckpointSha: targetBranchSha }, { now });
  assert.equal(moved.reservation.fencingToken, 2);
  assert.throws(() => reservations.resume(moved.registry, moved.reservation.reservationId, 1, {
    sourceSha, expectedCheckpointSha: targetBranchSha, checkpointSha: "c".repeat(64)
  }), error => error.code === "stale_fencing_token");
  assert.equal(acceptance.verifyLiveAcceptanceState(moved.registry, {
    phase: "transfer", reservationId: moved.reservation.reservationId, taskId: moved.reservation.taskId,
    checkpointSha: targetBranchSha, fencingToken: 1
  }), true);
});

test("explicit terminal release removes only the test reservation and preserves ordered audit", () => {
  const first = reservations.acquire(reservations.createEmptyRegistry(now), request(), {
    now, checkpoint: checkpoint()
  });
  const moved = reservations.transfer(first.registry, first.reservation.reservationId, 1,
    acceptance.TRANSFERRED_OWNER,
    { ownerAuthorized: true, expectedCheckpointSha: targetBranchSha }, { now });
  const released = reservations.release(moved.registry, moved.reservation.reservationId, 2,
    "completed", { ownerAuthorized: true, expectedCheckpointSha: targetBranchSha }, { now });
  assert.equal(released.registry.reservations.length, 0);
  assert.equal(acceptance.verifyLiveAcceptanceState(released.registry, {
    phase: "release", reservationId: first.reservation.reservationId, taskId: first.reservation.taskId,
    checkpointSha: targetBranchSha, fencingToken: 2
  }), true);
});

test("live acceptance rejects malformed SHAs and never reads a production task resource", () => {
  assert.throws(() => acceptance.buildAcceptanceRequest({
    sourceSha: "short", targetBranchSha, ownerId: "Afthen"
  }), /exact 40- or 64-character/);
  assert.throws(() => acceptance.buildInitialCheckpoint({
    sourceSha, targetBranchSha: "short"
  }), /exact 40- or 64-character/);
});

test("live workflow is one-click, input-free, owner-only on main, and isolates each authority transition", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../.github/workflows/durable-reservation-live-acceptance.yml"), "utf8");
  assert.match(workflow, /^"on":\s*$/m);
  assert.match(workflow, /workflow_dispatch:\s*\n\s*\npermissions:/);
  assert.match(workflow, /concurrency:\s*\n\s+group: durable-reservation-live-acceptance/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.doesNotMatch(workflow, /workflow_dispatch:\n\s+inputs:/);
  assert.doesNotMatch(workflow, /^\s+(?:push|schedule|issues|pull_request|workflow_run):/m);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main' && github\.actor == github\.repository_owner/);
  const authorityWorkflow = fs.readFileSync(path.join(__dirname, "../.github/workflows/agent-reservation-authority.yml"), "utf8");
  const dispatchInputs = authorityWorkflow.slice(authorityWorkflow.indexOf("  workflow_dispatch:"), authorityWorkflow.indexOf("  workflow_call:"));
  const reusableInputs = authorityWorkflow.slice(authorityWorkflow.indexOf("  workflow_call:"), authorityWorkflow.indexOf("\npermissions:"));
  assert.match(dispatchInputs, /fencing_token:\s*\n\s+description: Current fencing token\s*\n\s+required: false\s*\n\s+type: number/);
  assert.match(reusableInputs, /fencing_token:\s*\n\s+required: false\s*\n\s+type: string/);
  assert.match(workflow, /ACCEPTANCE_ID: run-\$\{\{ github\.run_id \}\}-attempt-\$\{\{ github\.run_attempt \}\}/);
  assert.match(workflow, /SOURCE_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /TARGET_BRANCH_SHA: \$\{\{ github\.sha \}\}/);
  assert.equal((workflow.match(/uses: \.\/\.github\/workflows\/agent-reservation-authority\.yml/g) || []).length, 3, "acquire, resume, and release use the reusable authority workflow; transfer uses the explicit isolated authority action");
  assert.equal((workflow.match(/operation: acquire/g) || []).length, 2);
  const transferJob = workflow.slice(workflow.indexOf("  transfer:"), workflow.indexOf("  stale_token_probe:"));
  assert.ok(transferJob.includes("runs-on: ubuntu-24.04"));
  assert.ok(transferJob.includes("id: transition"));
  assert.ok(transferJob.includes('operation: "transfer"'));
  assert.ok(transferJob.includes("FENCING_TOKEN: ${{ needs.resume.outputs.fencing_token }}"));
  assert.ok(transferJob.includes("EXPECTED_CHECKPOINT_SHA: ${{ needs.prepare.outputs.expected_checkpoint_sha }}"));
  assert.ok(transferJob.includes("fencing_token: ${{ steps.transition.outputs.fencing_token }}"));
  assert.ok(transferJob.includes("reservation_id: ${{ steps.transition.outputs.reservation_id }}"));
  assert.match(workflow, /operation: "transfer"/);
  const authorityAction = fs.readFileSync(path.join(__dirname, "../scripts/agent-reservation-authority-action.js"), "utf8");
  assert.match(authorityAction, /transfer/);
  assert.match(workflow, /operation: release/);
  assert.match(workflow, /operation: "resume"/);
  assert.match(workflow, /pre-transfer fencing token was accepted/);
  assert.match(workflow, /RESUMED_RESERVATION_ID/);
  assert.match(workflow, /INITIAL_FENCING_TOKEN/);
  assert.match(workflow, /same-task resume did not preserve/);
  assert.match(workflow, /verifyLiveAcceptanceState/);
  assert.match(workflow, /needs: \[prepare, acquire\]/);
  assert.match(workflow, /needs: \[prepare, resume\]/);
  assert.match(workflow, /needs: \[prepare, resume, transfer\]/);
  assert.match(workflow, /cleanup:/);
  assert.match(workflow, /needs.verify.result/);
  assert.match(workflow, /disposition: "abandoned"/);
  const releaseJob = workflow.slice(workflow.indexOf("  release:"), workflow.indexOf("  verify:"));
  assert.match(releaseJob, /needs\.stale_token_probe\.result == 'success'/);
  assert.match(workflow, /cancel-in-progress: false/);
  const cleanupJob = workflow.slice(workflow.indexOf("  cleanup:"));
  assert.match(cleanupJob, /needs\.acquire\.result == 'success'/);
  assert.doesNotMatch(workflow, /expiresAt|renewedAt|ttl_seconds|operation: renew|operation: watch/);
});
test("separate acceptance cycles use distinct task IDs and isolated shared resources", () => {
  const one = request("cycle-one");
  const two = request("cycle-two");
  assert.notEqual(one.taskId, two.taskId);
  assert.notEqual(one.reservationId, two.reservationId);
  assert.notDeepEqual(one.sharedResources, two.sharedResources);
  assert.equal(acceptance.taskIdForAcceptance("cycle-one"), one.taskId);
  assert.throws(() => acceptance.taskIdForAcceptance("../unsafe"), /unique lowercase slug/);
});

test("live acceptance tolerates registry-global fencing tokens advanced by unrelated tasks", () => {
  const seeded = reservations.createEmptyRegistry(now);
  seeded.sequence = 41;
  const first = reservations.acquire(seeded, request("global-sequence"), {
    now, checkpoint: checkpoint()
  });
  assert.equal(first.reservation.fencingToken, 42);
  const moved = reservations.transfer(first.registry, first.reservation.reservationId, 42,
    acceptance.TRANSFERRED_OWNER,
    { ownerAuthorized: true, expectedCheckpointSha: targetBranchSha }, { now });
  assert.equal(moved.reservation.fencingToken, 43);
  assert.equal(acceptance.verifyLiveAcceptanceState(moved.registry, {
    phase: "transfer", reservationId: first.reservation.reservationId,
    taskId: first.reservation.taskId, checkpointSha: targetBranchSha, fencingToken: 42
  }), true);
  const released = reservations.release(moved.registry, first.reservation.reservationId, 43,
    "completed", { ownerAuthorized: true, expectedCheckpointSha: targetBranchSha }, { now });
  assert.equal(acceptance.verifyLiveAcceptanceState(released.registry, {
    phase: "release", reservationId: first.reservation.reservationId,
    taskId: first.reservation.taskId, checkpointSha: targetBranchSha, fencingToken: 43
  }), true);
});
