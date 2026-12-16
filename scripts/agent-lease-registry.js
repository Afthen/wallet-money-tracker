"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { isHexSha, isValidIdentifier, hasControlCharacters } = require("./structured-text");

const SCHEMA_VERSION = 1;
const MAX_HISTORY = 200;
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 1800;
const TERMINAL_RUN_CONCLUSIONS = new Set(["success", "failure", "cancelled", "timed_out", "neutral", "skipped", "startup_failure", "stale"]);

class LeaseConflictError extends Error {
  constructor(code, message, conflicts = []) {
    super(message);
    this.name = "LeaseConflictError";
    this.code = code;
    this.conflicts = conflicts;
  }
}

function timestamp(value, field = "timestamp") {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(field + " must be a valid timestamp.");
  return date.toISOString();
}

function normalizePaths(values, field = "writeSet") {
  if (!Array.isArray(values)) throw new Error(field + " must be an array.");
  const normalized = values.map(value => {
    if (typeof value !== "string" || !value || value.length > 240 ||
        value !== value.trim() || value.startsWith("/") ||
        value.includes("\\") || value.includes("\0") ||
        hasControlCharacters(value)) {
      throw new Error(field + " contains an invalid relative POSIX path.");
    }
    const segments = value.split("/");
    if (segments.some(segment => !segment || segment === "." || segment === "..") ||
        path.posix.normalize(value) !== value) {
      throw new Error(field + " contains traversal, empty, or non-canonical path segments.");
    }
    return value;
  });
  const unique = [...new Set(normalized)].sort();
  if (unique.length !== normalized.length) throw new Error(field + " contains duplicate paths.");
  return unique;
}

function normalizeResources(values, field = "sharedResources") {
  if (!Array.isArray(values)) throw new Error(field + " must be an array.");
  const normalized = values.map(value => {
    if (typeof value !== "string" || !value || value.length > 240 ||
        value !== value.trim() || hasControlCharacters(value)) {
      throw new Error(field + " contains an invalid resource identifier.");
    }
    return value;
  });
  const unique = [...new Set(normalized)].sort();
  if (unique.length !== normalized.length) throw new Error(field + " contains duplicate resource identifiers.");
  return unique;
}

function normalizeBranch(value) {
  if (typeof value !== "string" || !value || value !== value.trim() ||
      value.includes("\\") || hasControlCharacters(value)) {
    throw new Error("branch must be a valid branch name.");
  }
  const name = value.startsWith("refs/heads/") ? value.slice("refs/heads/".length) : value;
  const segments = name.split("/");
  if (!name || name.startsWith("/") || segments.some(part => !part || part === "." || part === "..")) {
    throw new Error("branch must identify a valid head ref.");
  }
  return "refs/heads/" + name;
}

function normalizeRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("lease request must be an object.");
  }
  if (Object.hasOwn(input, "agentId")) throw new Error("agentId is not part of the lease identity contract.");
  const taskId = input.taskId;
  const executionId = input.executionId;
  if (!isValidIdentifier(taskId) || !isValidIdentifier(executionId)) {
    throw new Error("taskId and executionId must be valid controller-generated identifiers.");
  }
  const workflowRunId = String(input.workflowRunId ?? "");
  if (!/^\d+$/.test(workflowRunId) || !Number.isSafeInteger(Number(workflowRunId))) {
    throw new Error("workflowRunId must be a positive GitHub Actions run identifier.");
  }
  if (typeof input.sourceSha !== "string" || !isHexSha(input.sourceSha.toLowerCase())) {
    throw new Error("sourceSha must be an exact 40- or 64-character hexadecimal commit SHA.");
  }
  const writeSet = normalizePaths(input.writeSet || []);
  const sharedResources = normalizeResources(input.sharedResources || []);
  const targetBranchSha = input.targetBranchSha === undefined
    ? (writeSet.length > 0 ? input.sourceSha : null)
    : input.targetBranchSha;
  if (writeSet.length > 0) {
    if (typeof targetBranchSha !== "string" || !isHexSha(targetBranchSha.toLowerCase())) {
      throw new Error("code-writing leases require an exact targetBranchSha.");
    }
  } else if (targetBranchSha !== null) {
    throw new Error("resource-only leases must not identify a physical target branch SHA.");
  }
  if (writeSet.length === 0 && sharedResources.length === 0) {
    throw new Error("a lease must reserve at least one write path or shared resource.");
  }
  const branch = normalizeBranch(input.branch);
  const payload = { taskId, executionId, workflowRunId, branch, sourceSha: input.sourceSha.toLowerCase(), targetBranchSha: targetBranchSha === null ? null : targetBranchSha.toLowerCase(), writeSet, sharedResources };
  const requestDigest = crypto.createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
  if (input.requestDigest !== undefined && input.requestDigest !== requestDigest) {
    throw new Error("requestDigest does not match the canonical lease request.");
  }
  const leaseId = "lease-" + crypto.createHash("sha256").update(taskId + "\n" + executionId, "utf8").digest("hex").slice(0, 32);
  return { ...payload, requestDigest, leaseId };
}

function pathsOverlap(left, right) {
  return left === right || left.startsWith(right + "/") || right.startsWith(left + "/");
}

function leasesOverlap(left, right) {
  return left.writeSet.some(a => right.writeSet.some(b => pathsOverlap(a, b))) ||
    left.sharedResources.some(resource => right.sharedResources.includes(resource));
}

function validateLease(lease) {
  if (!lease || typeof lease !== "object" || Array.isArray(lease)) throw new Error("registry contains a malformed lease.");
  const normalized = normalizeRequest(lease);
  if (lease.leaseId !== normalized.leaseId || lease.requestDigest !== normalized.requestDigest ||
      !Number.isSafeInteger(lease.fencingToken) || lease.fencingToken < 1 ||
      !Number.isFinite(Date.parse(lease.acquiredAt)) ||
      !Number.isFinite(Date.parse(lease.renewedAt)) ||
      !Number.isFinite(Date.parse(lease.expiresAt))) {
    throw new Error("registry contains a lease outside the v1 contract.");
  }
  return lease;
}

function validateRegistry(registry) {
  if (!registry || typeof registry !== "object" || Array.isArray(registry) ||
      registry.schemaVersion !== SCHEMA_VERSION ||
      !Number.isSafeInteger(registry.revision) || registry.revision < 0 ||
      !Number.isSafeInteger(registry.sequence) || registry.sequence < 0 ||
      registry.revision < registry.sequence ||
      !Number.isFinite(Date.parse(registry.updatedAt)) ||
      !Array.isArray(registry.activeLeases) || !Array.isArray(registry.audit) ||
      registry.audit.length > MAX_HISTORY) {
    throw new Error("lease registry does not satisfy the v1 state contract.");
  }
  const ids = new Set();
  const tokens = new Set();
  for (const lease of registry.activeLeases) {
    validateLease(lease);
    if (ids.has(lease.leaseId)) throw new Error("lease registry contains duplicate lease IDs.");
    if (lease.fencingToken > registry.sequence) throw new Error("lease fencing token exceeds the registry sequence.");
    if (tokens.has(lease.fencingToken)) throw new Error("lease registry contains duplicate active fencing tokens.");
    if (Date.parse(lease.renewedAt) < Date.parse(lease.acquiredAt) || Date.parse(lease.expiresAt) <= Date.parse(lease.acquiredAt)) {
      throw new Error("lease timestamps are not monotonic.");
    }
    tokens.add(lease.fencingToken);
    ids.add(lease.leaseId);
  }
  for (let i = 0; i < registry.activeLeases.length; i += 1) {
    for (let j = i + 1; j < registry.activeLeases.length; j += 1) {
      if (leasesOverlap(registry.activeLeases[i], registry.activeLeases[j])) {
        throw new Error("lease registry contains overlapping active reservations.");
      }
    }
  }
  for (const event of registry.audit) {
    if (!event || typeof event !== "object" ||
        typeof event.eventId !== "string" || !event.eventId ||
        typeof event.leaseId !== "string" || !event.leaseId ||
        !["acquire", "renew", "release", "takeover"].includes(event.operation) ||
        !Number.isSafeInteger(event.fencingToken) || event.fencingToken < 1 ||
        !Number.isFinite(Date.parse(event.occurredAt))) {
      throw new Error("lease registry contains a malformed audit event.");
    }
  }
  return registry;
}

function createEmptyRegistry(now = new Date()) {
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    sequence: 0,
    updatedAt: timestamp(now, "now"),
    activeLeases: [],
    audit: []
  };
}

function appendAudit(registry, operation, lease, now, eventId = crypto.randomUUID()) {
  const audit = [...registry.audit, {
    eventId,
    leaseId: lease.leaseId,
    taskId: lease.taskId,
    executionId: lease.executionId,
    workflowRunId: lease.workflowRunId,
    operation,
    fencingToken: lease.fencingToken,
    occurredAt: timestamp(now, "now")
  }];
  return audit.slice(-MAX_HISTORY);
}

function nextRevision(registry, now) {
  return {
    ...registry,
    revision: registry.revision + 1,
    updatedAt: timestamp(now, "now")
  };
}

function validateTtl(ttlSeconds) {
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < MIN_TTL_SECONDS || ttlSeconds > MAX_TTL_SECONDS) {
    throw new Error("ttlSeconds must be between " + MIN_TTL_SECONDS + " and " + MAX_TTL_SECONDS + ".");
  }
}

function acquire(registryInput, requestInput, options = {}) {
  const registry = validateRegistry(registryInput);
  const request = normalizeRequest(requestInput);
  const now = timestamp(options.now || new Date(), "now");
  const ttlSeconds = options.ttlSeconds ?? 900;
  validateTtl(ttlSeconds);
  const existing = registry.activeLeases.find(lease => lease.leaseId === request.leaseId);
  if (existing) {
    if (existing.requestDigest === request.requestDigest && Date.parse(existing.expiresAt) > Date.parse(now)) {
      return { registry, lease: existing, idempotent: true };
    }
    throw new LeaseConflictError("idempotency_conflict", "this task execution already has a different or expired lease.");
  }
  const conflicts = registry.activeLeases.filter(lease => leasesOverlap(lease, request));
  if (conflicts.length) {
    throw new LeaseConflictError("write_set_overlap", "an active lease overlaps this write set or shared resource.", conflicts);
  }
  const fencingToken = registry.sequence + 1;
  const lease = {
    ...request,
    fencingToken,
    acquiredAt: now,
    renewedAt: now,
    expiresAt: new Date(Date.parse(now) + ttlSeconds * 1000).toISOString()
  };
  const next = nextRevision(registry, now);
  next.sequence = fencingToken;
  next.activeLeases = [...registry.activeLeases, lease];
  next.audit = appendAudit(registry, "acquire", lease, now, options.eventId);
  validateRegistry(next);
  return { registry: next, lease, idempotent: false };
}

function renew(registryInput, leaseId, fencingToken, options = {}) {
  const registry = validateRegistry(registryInput);
  const now = timestamp(options.now || new Date(), "now");
  const ttlSeconds = options.ttlSeconds ?? 900;
  validateTtl(ttlSeconds);
  const index = registry.activeLeases.findIndex(lease => lease.leaseId === leaseId);
  if (index < 0) throw new LeaseConflictError("stale_lease", "lease is no longer active.");
  const current = registry.activeLeases[index];
  if (current.fencingToken !== fencingToken) throw new LeaseConflictError("stale_fencing_token", "fencing token does not match the active lease.");
  if (Date.parse(current.expiresAt) <= Date.parse(now)) throw new LeaseConflictError("lease_expired", "expired leases cannot be renewed; verified takeover is required.");
  const updated = {
    ...current,
    renewedAt: now,
    expiresAt: new Date(Date.parse(now) + ttlSeconds * 1000).toISOString()
  };
  const next = nextRevision(registry, now);
  next.activeLeases = registry.activeLeases.map((lease, itemIndex) => itemIndex === index ? updated : lease);
  next.audit = appendAudit(registry, "renew", updated, now, options.eventId);
  validateRegistry(next);
  return { registry: next, lease: updated };
}

function release(registryInput, leaseId, fencingToken, options = {}) {
  const registry = validateRegistry(registryInput);
  const now = timestamp(options.now || new Date(), "now");
  const index = registry.activeLeases.findIndex(lease => lease.leaseId === leaseId);
  if (index < 0) throw new LeaseConflictError("stale_lease", "lease is no longer active.");
  const current = registry.activeLeases[index];
  if (current.fencingToken !== fencingToken) throw new LeaseConflictError("stale_fencing_token", "fencing token does not match the active lease.");
  const next = nextRevision(registry, now);
  next.activeLeases = registry.activeLeases.filter((lease, itemIndex) => itemIndex !== index);
  next.audit = appendAudit(registry, "release", current, now, options.eventId);
  validateRegistry(next);
  return { registry: next, released: current };
}

function takeoverMany(registryInput, oldLeaseClaims, newRequestInput, options = {}) {
  const registry = validateRegistry(registryInput);
  const now = timestamp(options.now || new Date(), "now");
  if (!Array.isArray(oldLeaseClaims) || oldLeaseClaims.length === 0) {
    throw new Error("takeover requires at least one verified expired lease claim.");
  }
  const seen = new Set();
  const previousLeases = [];
  for (const claim of oldLeaseClaims) {
    if (!claim || typeof claim !== "object" || typeof claim.leaseId !== "string" ||
        !Number.isSafeInteger(claim.fencingToken) || seen.has(claim.leaseId)) {
      throw new Error("takeover claims must contain unique lease IDs and exact fencing tokens.");
    }
    seen.add(claim.leaseId);
    const oldLease = registry.activeLeases.find(lease => lease.leaseId === claim.leaseId);
    if (!oldLease) throw new LeaseConflictError("stale_lease", "a takeover target is no longer active.");
    if (Date.parse(oldLease.expiresAt) > Date.parse(now)) {
      throw new LeaseConflictError("lease_not_expired", "a lease cannot be taken over before its expiry.");
    }
    if (claim.fencingToken !== oldLease.fencingToken) {
      throw new LeaseConflictError("stale_fencing_token", "takeover fencing token does not match the expired lease.");
    }
    if (claim.verifiedRunId !== oldLease.workflowRunId ||
        claim.runStatusVerified !== true ||
        claim.runStatus !== "completed" ||
        !TERMINAL_RUN_CONCLUSIONS.has(claim.runConclusion)) {
      throw new LeaseConflictError("owner_run_not_terminal", "takeover requires a verified completed workflow run with a terminal conclusion.");
    }
    previousLeases.push(oldLease);
  }
  const newRequest = normalizeRequest(newRequestInput);
  if (previousLeases.some(oldLease => oldLease.leaseId === newRequest.leaseId)) {
    throw new LeaseConflictError("idempotency_conflict", "takeover must identify a new execution.");
  }
  const previousIds = new Set(previousLeases.map(lease => lease.leaseId));
  const intermediate = {
    ...registry,
    activeLeases: registry.activeLeases.filter(lease => !previousIds.has(lease.leaseId)),
    audit: registry.audit
  };
  for (const oldLease of previousLeases) {
    intermediate.audit = appendAudit(intermediate, "takeover", oldLease, now, options.eventIds?.[oldLease.leaseId]);
  }
  const result = acquire(intermediate, newRequest, {
    now,
    ttlSeconds: options.ttlSeconds ?? 900,
    eventId: options.newEventId
  });
  return { registry: result.registry, previousLeases, lease: result.lease };
}

function takeover(registryInput, oldLeaseId, newRequestInput, options = {}) {
  return takeoverMany(registryInput, [{
    leaseId: oldLeaseId,
    fencingToken: options.expectedFencingToken,
    verifiedRunId: options.verifiedRunId,
    runStatusVerified: options.runStatusVerified,
    runStatus: options.runStatus,
    runConclusion: options.runConclusion
  }], newRequestInput, options);
}

module.exports = {
  SCHEMA_VERSION, MAX_HISTORY, MIN_TTL_SECONDS, MAX_TTL_SECONDS,
  TERMINAL_RUN_CONCLUSIONS, LeaseConflictError, normalizePaths, normalizeResources,
  normalizeBranch, normalizeRequest, pathsOverlap, leasesOverlap, validateRegistry,
  createEmptyRegistry, acquire, renew, release, takeover, takeoverMany
};
