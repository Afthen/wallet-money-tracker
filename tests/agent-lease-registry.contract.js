"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const lease = require("../scripts/agent-lease-registry");

const T0 = "2026-12-15T00:00:00.000Z";
const SHA = "a".repeat(64);

function request(overrides = {}) {
  return {
    taskId: "issue-101",
    executionId: "exec-101-a",
    workflowRunId: "49582727088",
    branch: "feat/task-101",
    sourceSha: SHA,
    targetBranchSha: "b".repeat(64),
    writeSet: ["src/a.js"],
    sharedResources: [],
    ...overrides
  };
}

function acquired(input = request(), options = {}) {
  return lease.acquire(lease.createEmptyRegistry(T0), input, { now: T0, ttlSeconds: 900, ...options });
}

test("initial registry has a versioned empty state and monotonic counters", () => {
  const registry = lease.createEmptyRegistry(T0);
  assert.deepEqual(registry, {
    schemaVersion: 1,
    revision: 0,
    sequence: 0,
    updatedAt: T0,
    activeLeases: [],
    audit: []
  });
  assert.equal(lease.validateRegistry(registry), registry);
});

test("normalizes task identity, exact source SHA, branch and sorted write sets", () => {
  const normalized = lease.normalizeRequest(request({
    branch: "refs/heads/feature/task-101",
    writeSet: ["tests/z.test.js", "src/a.js"],
    sharedResources: ["manifest:caller-hashes"]
  }));
  assert.equal(normalized.branch, "refs/heads/feature/task-101");
  assert.equal(normalized.sourceSha, SHA);
  assert.equal(normalized.targetBranchSha, "b".repeat(64));
  assert.deepEqual(normalized.writeSet, ["src/a.js", "tests/z.test.js"]);
  assert.deepEqual(normalized.sharedResources, ["manifest:caller-hashes"]);
  assert.match(normalized.leaseId, /^lease-[0-9a-f]{32}$/);
  assert.match(normalized.requestDigest, /^[0-9a-f]{64}$/);
});

test("rejects agent identity and malformed or non-canonical write paths", () => {
  assert.throws(() => lease.normalizeRequest(request({ agentId: "agent-a" })), /agentId/);
  for (const writeSet of [["../secrets.txt"], ["/absolute/path"], ["src\\a.js"], ["src//a.js"], ["src/./a.js"], ["src/a.js", "src/a.js"]]) {
    assert.throws(() => lease.normalizeRequest(request({ writeSet })));
  }
  assert.throws(() => lease.normalizeRequest(request({ writeSet: [], sharedResources: [] })), /at least one/);
});

test("rejects malformed source SHAs, branch names and workflow run IDs", () => {
  assert.throws(() => lease.normalizeRequest(request({ sourceSha: "abc" })), /sourceSha/);
  assert.throws(() => lease.normalizeRequest(request({ targetBranchSha: "not-a-commit" })), /targetBranchSha/);
  assert.throws(() => lease.normalizeRequest(request({ branch: "refs/heads/../main" })), /branch/);
  assert.throws(() => lease.normalizeRequest(request({ workflowRunId: "run-1" })), /workflowRunId/);
});

test("two disjoint write sets can be leased concurrently with distinct fencing tokens", () => {
  const first = acquired();
  const second = lease.acquire(first.registry, request({
    taskId: "issue-102",
    executionId: "exec-102-a",
    workflowRunId: "49582727089",
    writeSet: ["src/b.js"]
  }), { now: T0, ttlSeconds: 900 });
  assert.equal(second.registry.activeLeases.length, 2);
  assert.deepEqual(second.registry.activeLeases.map(item => item.fencingToken), [1, 2]);
  assert.equal(second.registry.sequence, 2);
  assert.equal(second.registry.revision, 2);
});

test("overlapping exact paths and ancestor paths are rejected", () => {
  const first = acquired(request({ writeSet: ["src/module/a.js"] }));
  assert.throws(
    () => lease.acquire(first.registry, request({
      taskId: "issue-102", executionId: "exec-102-a", writeSet: ["src/module/a.js"]
    }), { now: T0 }),
    error => error.code === "write_set_overlap" && error.conflicts.length === 1
  );
  assert.throws(
    () => lease.acquire(first.registry, request({
      taskId: "issue-103", executionId: "exec-103-a", writeSet: ["src/module"]
    }), { now: T0 }),
    error => error.code === "write_set_overlap"
  );
});

test("shared resources serialize otherwise disjoint write sets", () => {
  const first = acquired(request({ sharedResources: ["agent-task-graph-manifest"] }));
  assert.throws(
    () => lease.acquire(first.registry, request({
      taskId: "issue-102", executionId: "exec-102-a",
      writeSet: ["docs/other.md"],
      sharedResources: ["agent-task-graph-manifest"]
    }), { now: T0 }),
    error => error.code === "write_set_overlap"
  );
});

test("same execution acquisition is idempotent but changed request identity is rejected", () => {
  const first = acquired();
  const retry = lease.acquire(first.registry, request(), { now: "2026-12-15T00:01:00.000Z" });
  assert.equal(retry.idempotent, true);
  assert.equal(retry.lease.fencingToken, first.lease.fencingToken);
  assert.equal(retry.registry, first.registry);
  assert.throws(
    () => lease.acquire(first.registry, request({ writeSet: ["src/changed.js"] }), { now: T0 }),
    error => error.code === "idempotency_conflict"
  );
});

test("renewal requires the exact active fencing token and a non-expired lease", () => {
  const first = acquired();
  const renewed = lease.renew(first.registry, first.lease.leaseId, first.lease.fencingToken, {
    now: "2026-12-15T00:05:00.000Z",
    ttlSeconds: 900
  });
  assert.equal(renewed.lease.fencingToken, first.lease.fencingToken);
  assert.equal(renewed.lease.expiresAt, "2026-12-15T00:20:00.000Z");
  assert.throws(
    () => lease.renew(renewed.registry, renewed.lease.leaseId, renewed.lease.fencingToken + 1, { now: "2026-12-15T00:06:00.000Z" }),
    error => error.code === "stale_fencing_token"
  );
  assert.throws(
    () => lease.renew(first.registry, first.lease.leaseId, first.lease.fencingToken, { now: "2026-12-15T00:16:00.000Z" }),
    error => error.code === "lease_expired"
  );
});

test("release requires the exact fencing token and a released lease cannot be released twice", () => {
  const first = acquired();
  assert.throws(
    () => lease.release(first.registry, first.lease.leaseId, first.lease.fencingToken + 1, { now: T0 }),
    error => error.code === "stale_fencing_token"
  );
  const released = lease.release(first.registry, first.lease.leaseId, first.lease.fencingToken, {
    now: "2026-12-15T00:03:00.000Z"
  });
  assert.equal(released.registry.activeLeases.length, 0);
  assert.equal(released.registry.audit.at(-1).operation, "release");
  assert.throws(
    () => lease.release(released.registry, first.lease.leaseId, first.lease.fencingToken, { now: T0 }),
    error => error.code === "stale_lease"
  );
});

test("fencing tokens remain monotonic after release and reject stale holders", () => {
  const first = acquired();
  const released = lease.release(first.registry, first.lease.leaseId, first.lease.fencingToken, { now: T0 });
  const second = lease.acquire(released.registry, request({
    taskId: "issue-101", executionId: "exec-101-b", workflowRunId: "49582727090"
  }), { now: "2026-12-15T00:01:00.000Z" });
  assert.equal(second.lease.fencingToken, 2);
  assert.throws(
    () => lease.release(second.registry, second.lease.leaseId, first.lease.fencingToken, { now: "2026-12-15T00:02:00.000Z" }),
    error => error.code === "stale_fencing_token"
  );
});

test("expired overlapping lease requires verified terminal owner-run status before takeover", () => {
  const first = acquired();
  const nextRequest = request({
    taskId: "issue-102", executionId: "exec-102-a", workflowRunId: "49582727091",
    writeSet: ["src/a.js"]
  });
  assert.throws(
    () => lease.takeover(first.registry, first.lease.leaseId, nextRequest, {
      now: "2026-12-15T00:16:00.000Z", expectedFencingToken: first.lease.fencingToken,
      verifiedRunId: first.lease.workflowRunId, runStatusVerified: true,
      runStatus: "completed", runConclusion: "in_progress"
    }),
    error => error.code === "owner_run_not_terminal"
  );
  assert.throws(
    () => lease.takeover(first.registry, first.lease.leaseId, nextRequest, {
      now: "2026-12-15T00:16:00.000Z", expectedFencingToken: first.lease.fencingToken,
      verifiedRunId: "wrong-run", runStatusVerified: true,
      runStatus: "completed", runConclusion: "success"
    }),
    error => error.code === "owner_run_not_terminal"
  );
  const taken = lease.takeover(first.registry, first.lease.leaseId, nextRequest, {
    now: "2026-12-15T00:16:00.000Z",
    expectedFencingToken: first.lease.fencingToken,
    verifiedRunId: first.lease.workflowRunId,
    runStatusVerified: true,
    runStatus: "completed",
    runConclusion: "success",
    ttlSeconds: 900
  });
  assert.equal(taken.registry.activeLeases.length, 1);
  assert.equal(taken.registry.activeLeases[0].taskId, "issue-102");
  assert.equal(taken.registry.activeLeases[0].fencingToken, 2);
  assert.deepEqual(taken.registry.audit.slice(-2).map(item => item.operation), ["takeover", "acquire"]);
});

test("one takeover can atomically clear multiple verified expired disjoint leases", () => {
  const first = acquired(request({ writeSet: ["src/a.js"] }));
  const second = lease.acquire(first.registry, request({
    taskId: "issue-102", executionId: "exec-102-a", workflowRunId: "49582727089",
    writeSet: ["src/b.js"]
  }), { now: T0 });
  const nextRequest = request({
    taskId: "issue-103", executionId: "exec-103-a", workflowRunId: "49582727090",
    writeSet: ["src/a.js", "src/b.js"]
  });
  const taken = lease.takeoverMany(second.registry, [
    {
      leaseId: first.lease.leaseId, fencingToken: first.lease.fencingToken,
      verifiedRunId: first.lease.workflowRunId, runStatusVerified: true,
      runStatus: "completed", runConclusion: "success"
    },
    {
      leaseId: second.lease.leaseId, fencingToken: second.lease.fencingToken,
      verifiedRunId: second.lease.workflowRunId, runStatusVerified: true,
      runStatus: "completed", runConclusion: "cancelled"
    }
  ], nextRequest, { now: "2026-12-15T00:16:00.000Z", ttlSeconds: 900 });
  assert.equal(taken.previousLeases.length, 2);
  assert.equal(taken.registry.activeLeases.length, 1);
  assert.equal(taken.lease.fencingToken, 3);
  assert.deepEqual(taken.registry.audit.slice(-3).map(item => item.operation), ["takeover", "takeover", "acquire"]);
});

test("takeover cannot occur before expiry", () => {
  const first = acquired();
  assert.throws(
    () => lease.takeover(first.registry, first.lease.leaseId, request({
      taskId: "issue-102", executionId: "exec-102-a", writeSet: ["src/a.js"]
    }), {
      now: "2026-12-15T00:05:00.000Z",
      expectedFencingToken: first.lease.fencingToken,
      verifiedRunId: first.lease.workflowRunId,
      runStatusVerified: true,
      runStatus: "completed",
      runConclusion: "success"
    }),
    error => error.code === "lease_not_expired"
  );
});

test("registry validation rejects overlapping active leases and fencing sequence regression", () => {
  const first = acquired();
  const second = lease.acquire(first.registry, request({
    taskId: "issue-102", executionId: "exec-102-a", writeSet: ["src/b.js"]
  }), { now: T0 });
  const corrupt = structuredClone(second.registry);
  const { requestDigest: ignoredDigest, ...secondLeaseRequest } = corrupt.activeLeases[1];
  const overlappingRequest = lease.normalizeRequest({
    ...secondLeaseRequest,
    writeSet: ["src/a.js"]
  });
  corrupt.activeLeases[1] = {
    ...corrupt.activeLeases[1],
    writeSet: overlappingRequest.writeSet,
    requestDigest: overlappingRequest.requestDigest
  };
  assert.throws(() => lease.validateRegistry(corrupt), /overlapping active reservations/);
  const regressed = structuredClone(second.registry);
  regressed.sequence = 1;
  assert.throws(() => lease.validateRegistry(regressed), /fencing token exceeds/);
});

test("audit history is bounded while fencing sequence remains monotonic", () => {
  let current = acquired().registry;
  const leaseId = current.activeLeases[0].leaseId;
  const token = current.activeLeases[0].fencingToken;
  for (let index = 1; index <= 220; index += 1) {
    const now = new Date(Date.parse(T0) + index * 1000).toISOString();
    current = lease.renew(current, leaseId, token, {
      now,
      ttlSeconds: 900,
      eventId: "renew-" + index
    }).registry;
  }
  assert.equal(current.audit.length, lease.MAX_HISTORY);
  assert.equal(current.sequence, 1);
  assert.equal(current.revision, 221);
});

test("lease schema is strict and includes the state-only registry contract", () => {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, "../schemas/agent-lease-registry.v1.schema.json"), "utf8"));
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.schemaVersion.const, 1);
  assert.equal(schema.properties.sequence.type, "integer");
  assert.equal(schema.properties.revision.type, "integer");
  assert.equal(schema.properties.activeLeases.items.$ref, "#/$defs/lease");
  assert.equal(schema.properties.audit.maxItems, lease.MAX_HISTORY);
  assert.equal(schema.$defs.lease.properties.fencingToken.minimum, 1);
  assert.equal(schema.$defs.lease.properties.workflowRunId.type, "string");
});



test("resource-only leases preserve their canonical target SHA without granting code-write scope", () => {
  const normalized = lease.normalizeRequest(request({
    branch: "feat/logical-probe",
    writeSet: [],
    sharedResources: ["agent-lease-takeover-probe"]
  }));
  assert.equal(normalized.targetBranchSha, "b".repeat(64));
  assert.deepEqual(normalized.writeSet, []);
  assert.deepEqual(normalized.sharedResources, ["agent-lease-takeover-probe"]);
  assert.throws(() => lease.normalizeRequest(request({
    branch: "feat/logical-probe",
    writeSet: [],
    sharedResources: ["agent-lease-takeover-probe"],
    targetBranchSha: "not-a-sha"
  })), /targetBranchSha/);
});
