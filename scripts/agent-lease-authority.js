"use strict";

const lease = require("./agent-lease-registry");

const STATE_PATH = "registry.json";
const DEFAULT_STATE_REF = "agent-leases";
const MAX_CAS_RETRIES = 5;
const DEFAULT_TTL_SECONDS = 1800;
const DEFAULT_RENEW_SECONDS = 600;
const DEFAULT_POLL_SECONDS = 300;
const NON_FAST_FORWARD_MESSAGES = new Set([
  "reference cannot be updated",
  "update is not a fast forward"
]);

function stateRefName(value) {
  const ref = value || DEFAULT_STATE_REF;
  if (ref === DEFAULT_STATE_REF) return ref;
  if (!ref.startsWith("agent-leases-test-")) {
    throw new Error("only the production agent-leases ref or a run-scoped agent-leases-test ref is allowed.");
  }
  const suffix = ref.slice("agent-leases-test-".length);
  if (!suffix || !Number.isSafeInteger(Number(suffix)) || String(Number(suffix)) !== suffix) {
    throw new Error("test state refs must end in a numeric workflow run ID.");
  }
  return ref;
}

function isNotFound(error) {
  return error && error.status === 404;
}

function isNonFastForward(error) {
  if (!error || error.status !== 422) return false;
  return NON_FAST_FORWARD_MESSAGES.has(String(error.message || "").trim().toLowerCase());
}

function decodeRequest(encoded) {
  if (typeof encoded !== "string" || !encoded || encoded.length > 256000) {
    throw new Error("request_b64 must contain a bounded encoded lease request.");
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  } catch {
    throw new Error("request_b64 is not valid base64-encoded JSON.");
  }
  return lease.normalizeRequest(parsed);
}

async function readRegistry(github, owner, repo, refName) {
  let ref;
  try {
    ref = await github.rest.git.getRef({ owner, repo, ref: "heads/" + refName });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  const headSha = ref.data.object.sha;
  const commit = await github.rest.git.getCommit({ owner, repo, commit_sha: headSha });
  const tree = await github.rest.git.getTree({
    owner, repo, tree_sha: commit.data.tree.sha, recursive: "true"
  });
  if (tree.data.truncated || tree.data.tree.length !== 1 ||
      tree.data.tree[0].path !== STATE_PATH || tree.data.tree[0].type !== "blob") {
    throw new Error("lease state ref is not state-only; expected exactly registry.json.");
  }
  const file = await github.rest.repos.getContent({
    owner, repo, path: STATE_PATH, ref: headSha
  });
  if (Array.isArray(file.data) || file.data.type !== "file" || file.data.encoding !== "base64") {
    throw new Error("lease registry content is not a single base64-encoded file.");
  }
  let registry;
  try {
    registry = JSON.parse(Buffer.from(file.data.content, "base64").toString("utf8"));
  } catch {
    throw new Error("lease registry JSON is malformed.");
  }
  lease.validateRegistry(registry);
  return { headSha, treeSha: commit.data.tree.sha, registry };
}

async function initializeRegistry(github, owner, repo, refName, now) {
  const registry = lease.createEmptyRegistry(now);
  const blob = await github.rest.git.createBlob({
    owner, repo,
    content: JSON.stringify(registry) + "\n",
    encoding: "utf-8"
  });
  const tree = await github.rest.git.createTree({
    owner, repo,
    tree: [{ path: STATE_PATH, mode: "100644", type: "blob", sha: blob.data.sha }]
  });
  const commit = await github.rest.git.createCommit({
    owner, repo,
    message: "Initialize state-only agent lease registry",
    tree: tree.data.sha,
    parents: []
  });
  try {
    await github.rest.git.createRef({
      owner, repo,
      ref: "refs/heads/" + refName,
      sha: commit.data.sha
    });
    return true;
  } catch (error) {
    if (error.status !== 422) throw error;
    const existing = await readRegistry(github, owner, repo, refName);
    if (existing) return false;
    throw error;
  }
}

async function commitRegistry(github, owner, repo, refName, current, registry, message) {
  lease.validateRegistry(registry);
  const blob = await github.rest.git.createBlob({
    owner, repo,
    content: JSON.stringify(registry) + "\n",
    encoding: "utf-8"
  });
  const tree = await github.rest.git.createTree({
    owner, repo,
    base_tree: current.treeSha,
    tree: [{ path: STATE_PATH, mode: "100644", type: "blob", sha: blob.data.sha }]
  });
  const commit = await github.rest.git.createCommit({
    owner, repo,
    message,
    tree: tree.data.sha,
    parents: [current.headSha]
  });
  await github.rest.git.updateRef({
    owner, repo,
    ref: "heads/" + refName,
    sha: commit.data.sha,
    force: false
  });
  return commit.data.sha;
}

async function mutateRegistry(github, owner, repo, refName, transform, options = {}) {
  const maxRetries = options.maxRetries ?? MAX_CAS_RETRIES;
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    const now = options.now || new Date().toISOString();
    let current = await readRegistry(github, owner, repo, refName);
    if (!current) {
      await initializeRegistry(github, owner, repo, refName, now);
      continue;
    }
    const outcome = await transform(current.registry, now);
    if (!outcome.changed) {
      return { ...outcome, headSha: current.headSha, attempts: attempt };
    }
    try {
      const headSha = await commitRegistry(
        github, owner, repo, refName, current, outcome.registry,
        options.message || "Update agent lease registry"
      );
      return { ...outcome, headSha, attempts: attempt };
    } catch (error) {
      if (isNonFastForward(error)) continue;
      throw error;
    }
  }
  throw new Error("lease registry CAS retry budget exhausted; no stale commit was force-applied.");
}

async function verifiedRun(github, owner, repo, workflowRunId) {
  const runId = Number(workflowRunId);
  if (!Number.isSafeInteger(runId) || runId < 1) throw new Error("lease owner run ID is invalid.");
  const response = await github.rest.actions.getWorkflowRun({ owner, repo, run_id: runId });
  if (String(response.data.id) !== String(workflowRunId)) {
    throw new Error("GitHub returned a different workflow run ID during takeover verification.");
  }
  return {
    runId: String(response.data.id),
    status: response.data.status,
    conclusion: response.data.conclusion
  };
}

async function acquireLease(github, owner, repo, refName, request, options = {}) {
  const sourceRequest = lease.normalizeRequest(request);
  const targetRef = sourceRequest.branch.slice("refs/heads/".length);
  const liveTarget = await github.rest.git.getRef({ owner, repo, ref: "heads/" + targetRef });
  const targetBranchSha = liveTarget && liveTarget.data && liveTarget.data.object && liveTarget.data.object.sha;
  if (typeof targetBranchSha !== "string" || !lease.normalizeRequest({
    ...sourceRequest,
    targetBranchSha,
    requestDigest: undefined
  }).targetBranchSha) {
    throw new Error("target branch ref did not resolve to an exact commit SHA; lease acquisition is denied.");
  }
  const normalizedRequest = lease.normalizeRequest({
    ...sourceRequest,
    targetBranchSha,
    requestDigest: undefined
  });
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  return mutateRegistry(github, owner, repo, refName, async (registry, now) => {
    try {
      const result = lease.acquire(registry, normalizedRequest, { now, ttlSeconds });
      return {
        changed: !result.idempotent,
        registry: result.registry,
        acquired: true,
        idempotent: result.idempotent,
        lease: result.lease,
        reason: null
      };
    } catch (error) {
      if (!(error instanceof lease.LeaseConflictError) || error.code !== "write_set_overlap") {
        if (error instanceof lease.LeaseConflictError) {
          return { changed: false, registry, acquired: false, reason: error.code, detail: error.message };
        }
        throw error;
      }
      const nowMs = Date.parse(now);
      const claims = [];
      for (const conflict of error.conflicts) {
        if (Date.parse(conflict.expiresAt) > nowMs) {
          return {
            changed: false, registry, acquired: false, reason: "write_set_overlap",
            detail: "an overlapping lease has not expired.", conflicts: error.conflicts
          };
        }
        const ownerRun = await verifiedRun(github, owner, repo, conflict.workflowRunId);
        if (ownerRun.status !== "completed" ||
            !lease.TERMINAL_RUN_CONCLUSIONS.has(ownerRun.conclusion)) {
          return {
            changed: false, registry, acquired: false, reason: "owner_run_not_terminal",
            detail: "an expired overlapping lease still has an active or unverified owner run.",
            conflicts: error.conflicts
          };
        }
        claims.push({
          leaseId: conflict.leaseId,
          fencingToken: conflict.fencingToken,
          verifiedRunId: ownerRun.runId,
          runStatusVerified: true,
          runStatus: ownerRun.status,
          runConclusion: ownerRun.conclusion
        });
      }
      const taken = lease.takeoverMany(registry, claims, normalizedRequest, { now, ttlSeconds });
      return {
        changed: true,
        registry: taken.registry,
        acquired: true,
        idempotent: false,
        lease: taken.lease,
        reason: "verified_expired_lease_takeover",
        previousLeases: taken.previousLeases
      };
    }
  }, { message: "Acquire agent write-set lease", now: options.now });
}

async function renewLease(github, owner, repo, refName, leaseId, fencingToken, options = {}) {
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  return mutateRegistry(github, owner, repo, refName, (registry, now) => {
    const result = lease.renew(registry, leaseId, fencingToken, { now, ttlSeconds });
    return { changed: true, registry: result.registry, renewed: true, lease: result.lease };
  }, { message: "Renew agent write-set lease", now: options.now });
}

async function releaseLease(github, owner, repo, refName, leaseId, fencingToken, options = {}) {
  return mutateRegistry(github, owner, repo, refName, (registry, now) => {
    const result = lease.release(registry, leaseId, fencingToken, { now });
    return { changed: true, registry: result.registry, released: true, lease: result.released };
  }, { message: "Release agent write-set lease", now: options.now });
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function watchLease(github, owner, repo, refName, options = {}) {
  const workflowRunId = String(options.workflowRunId || "");
  const leaseId = options.leaseId;
  const fencingToken = Number(options.fencingToken);
  const executeJobName = options.executeJobName;
  if (!workflowRunId || !leaseId || !Number.isSafeInteger(fencingToken) || fencingToken < 1 ||
      typeof executeJobName !== "string" || !executeJobName) {
    throw new Error("watch requires the exact owner run, lease ID, fencing token, and execution job name.");
  }
  const pollSeconds = options.pollSeconds ?? DEFAULT_POLL_SECONDS;
  const renewSeconds = options.renewSeconds ?? DEFAULT_RENEW_SECONDS;
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  let lastRenewedAt = Date.now();
  let missingJobPolls = 0;
  while (true) {
    const response = await github.rest.actions.listJobsForWorkflowRun({
      owner, repo, run_id: Number(workflowRunId), per_page: 100
    });
    const executeJob = response.data.jobs.find(job => job.name === executeJobName);
    if (!executeJob) {
      missingJobPolls += 1;
      if (missingJobPolls >= 5) throw new Error("execution job was not found in its owning workflow run.");
    } else {
      missingJobPolls = 0;
      if (executeJob.status === "completed") break;
    }
    if (Date.now() - lastRenewedAt >= renewSeconds * 1000) {
      await renewLease(github, owner, repo, refName, leaseId, fencingToken, { ttlSeconds });
      lastRenewedAt = Date.now();
    }
    await delay(pollSeconds * 1000);
  }
  const released = await releaseLease(github, owner, repo, refName, leaseId, fencingToken);
  return { released: true, lease: released.lease, headSha: released.headSha };
}

async function cleanupTestRef(github, owner, repo, refName) {
  if (!refName.startsWith("agent-leases-test-")) {
    throw new Error("cleanup is restricted to run-scoped test registry refs.");
  }
  const current = await readRegistry(github, owner, repo, refName);
  if (!current) return { cleaned: true, alreadyAbsent: true };
  if (current.registry.activeLeases.length !== 0) {
    throw new Error("test registry cannot be deleted while active leases remain.");
  }
  await github.rest.git.deleteRef({ owner, repo, ref: "heads/" + refName });
  return { cleaned: true, alreadyAbsent: false };
}

async function runAuthority({ github, core, context, inputs }) {
  const owner = context.repo.owner;
  const repo = context.repo.repo;
  const refName = stateRefName(inputs.registry_ref);
  if (refName !== DEFAULT_STATE_REF) {
    throw new Error("operational lease authority is restricted to the agent-leases state ref.");
  }
  const operation = inputs.operation;
  const workflowRunId = String(inputs.workflow_run_id || context.runId || "");
  if (String(context.runId) !== workflowRunId) {
    throw new Error("authority request is not bound to the calling workflow run ID.");
  }
  if (operation === "acquire") {
    const request = decodeRequest(inputs.request_b64);
    if (request.workflowRunId !== workflowRunId) {
      throw new Error("lease request workflowRunId does not match the calling workflow run.");
    }
    const result = await acquireLease(github, owner, repo, refName, request, {
      ttlSeconds: Number(inputs.ttl_seconds || DEFAULT_TTL_SECONDS)
    });
    core.setOutput("acquired", result.acquired ? "true" : "false");
    core.setOutput("lease_id", result.lease?.leaseId || "");
    core.setOutput("fencing_token", result.lease?.fencingToken ? String(result.lease.fencingToken) : "");
    core.setOutput("expires_at", result.lease?.expiresAt || "");
    core.setOutput("target_branch_sha", result.lease?.targetBranchSha || "");
    core.setOutput("reason", result.reason || "");
    core.info(JSON.stringify({
      operation, acquired: result.acquired, reason: result.reason,
      leaseId: result.lease?.leaseId, fencingToken: result.lease?.fencingToken,
      attempts: result.attempts
    }));
    if (!result.acquired) core.setFailed("lease acquisition rejected: " + (result.reason || "unknown fail-closed reason"));
    return result;
  }
  if (operation === "renew") {
    const result = await renewLease(github, owner, repo, refName, inputs.lease_id, Number(inputs.fencing_token), {
      ttlSeconds: Number(inputs.ttl_seconds || DEFAULT_TTL_SECONDS)
    });
    core.setOutput("renewed", "true");
    core.setOutput("expires_at", result.lease.expiresAt);
    return result;
  }
  if (operation === "release") {
    const result = await releaseLease(github, owner, repo, refName, inputs.lease_id, Number(inputs.fencing_token));
    core.setOutput("released", "true");
    return result;
  }
  if (operation === "watch") {
    const result = await watchLease(github, owner, repo, refName, {
      workflowRunId,
      leaseId: inputs.lease_id,
      fencingToken: inputs.fencing_token,
      executeJobName: inputs.execute_job_name,
      ttlSeconds: Number(inputs.ttl_seconds || DEFAULT_TTL_SECONDS),
      pollSeconds: Number(inputs.poll_seconds || DEFAULT_POLL_SECONDS),
      renewSeconds: Number(inputs.renew_seconds || DEFAULT_RENEW_SECONDS)
    });
    core.setOutput("released", "true");
    core.setOutput("expires_at", "");
    return result;
  }
  throw new Error("unsupported lease authority operation.");
}

module.exports = {
  STATE_PATH, DEFAULT_STATE_REF, MAX_CAS_RETRIES, DEFAULT_TTL_SECONDS,
  DEFAULT_RENEW_SECONDS, DEFAULT_POLL_SECONDS, stateRefName, isNonFastForward,
  readRegistry, initializeRegistry, commitRegistry, mutateRegistry,
  verifiedRun, acquireLease, renewLease, releaseLease, watchLease,
  cleanupTestRef, runAuthority
};
