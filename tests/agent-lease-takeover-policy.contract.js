"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const policy = require("../config/agent-lease-takeover-probe.v1.json");

test("takeover probe policy is a fixed, versioned JSON contract", () => {
  assert.equal(policy.schemaVersion, 1);
  assert.equal(policy.seedTtlSeconds, 60);
  assert.equal(policy.takeoverTtlSeconds, 1800);
  assert.ok(policy.seedExpiryWaitSeconds > policy.seedTtlSeconds);
  assert.equal(policy.resource, "agent-leases-takeover-probe");
  assert.deepEqual(policy.writeSet, []);
  assert.equal(policy.invariants.seedRequiresGloballyEmptyRegistry, true);
  assert.equal(policy.invariants.takeoverRequiresExactExpiredSoleActiveSeed, true);
  assert.equal(policy.invariants.postTakeoverActiveLeaseCount, 1);
  assert.equal(policy.invariants.postReleaseActiveLeaseCount, 0);
  assert.deepEqual(policy.invariants.requireOrderedUniqueAuditEvents, ["takeover", "acquire", "release"]);
});
