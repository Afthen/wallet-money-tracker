"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const authority = require("../scripts/agent-lease-authority");
const registry = require("../scripts/agent-lease-registry");

function fakeGithub() {
  const state = {
    refs: new Map(),
    commits: new Map(),
    trees: new Map(),
    blobs: new Map(),
    runs: new Map(),
    jobs: new Map(),
    counter: 0
  };
  const nextSha = kind => kind + "-" + (++state.counter);
  const refKey = ref => ref.startsWith("refs/") ? ref.slice("refs/".length) : ref;
  const getCommit = sha => {
    const commit = state.commits.get(sha);
    if (!commit) throw Object.assign(new Error("Not Found"), { status: 404 });
    return commit;
  };
  const github = {
    rest: {
      git: {
        getRef: async ({ ref }) => {
          const sha = state.refs.get(refKey(ref));
          if (!sha) throw Object.assign(new Error("Not Found"), { status: 404 });
          return { data: { object: { sha } } };
        },
        getCommit: async ({ commit_sha }) => ({ data: getCommit(commit_sha) }),
        getTree: async ({ tree_sha }) => ({
          data: { tree: structuredClone(state.trees.get(tree_sha) || []), truncated: false }
        }),
        createBlob: async ({ content }) => {
          const sha = nextSha("blob");
          state.blobs.set(sha, content);
          return { data: { sha } };
        },
        createTree: async ({ base_tree, tree }) => {
          const entries = base_tree ? structuredClone(state.trees.get(base_tree) || []) : [];
          for (const entry of tree) {
            const existing = entries.findIndex(item => item.path === entry.path);
            if (existing >= 0) entries[existing] = structuredClone(entry);
            else entries.push(structuredClone(entry));
          }
          const sha = nextSha("tree");
          state.trees.set(sha, entries);
          return { data: { sha } };
        },
        createCommit: async ({ message, tree, parents = [] }) => {
          const sha = nextSha("commit");
          state.commits.set(sha, {
            sha,
            message,
            tree: { sha: tree },
            parents: parents.map(parent => ({ sha: parent }))
          });
          return { data: { sha } };
        },
        createRef: async ({ ref, sha }) => {
          const key = refKey(ref);
          if (state.refs.has(key)) throw Object.assign(new Error("Reference already exists"), { status: 422 });
          state.refs.set(key, sha);
          return { data: { ref, object: { sha } } };
        },
        updateRef: async ({ ref, sha, force }) => {
          const key = refKey(ref);
          const current = state.refs.get(key);
          const candidate = getCommit(sha);
          if (!current) throw Object.assign(new Error("Not Found"), { status: 404 });
          const fastForward = candidate.parents.some(parent => parent.sha === current);
          if (!force && !fastForward) {
            throw Object.assign(new Error("Update is not a fast forward"), { status: 422 });
          }
          state.refs.set(key, sha);
          return { data: { ref, object: { sha } } };
        },
        deleteRef: async ({ ref }) => {
          const key = refKey(ref);
          if (!state.refs.has(key)) throw Object.assign(new Error("Not Found"), { status: 404 });
          state.refs.delete(key);
          return { data: {} };
        }
      },
      repos: {
        getContent: async ({ path, ref }) => {
          const commit = getCommit(ref);
          const entries = state.trees.get(commit.tree.sha) || [];
          const entry = entries.find(item => item.path === path);
          if (!entry) throw Object.assign(new Error("Not Found"), { status: 404 });
          const content = state.blobs.get(entry.sha);
          return {
            data: {
              type: "file",
              encoding: "base64",
              content: Buffer.from(content, "utf8").toString("base64")
            }
          };
        }
      },
      actions: {
        getWorkflowRun: async ({ run_id }) => {
          const run = state.runs.get(String(run_id));
          if (!run) throw Object.assign(new Error("Not Found"), { status: 404 });
          return { data: { id: Number(run_id), ...run } };
        },
        listJobsForWorkflowRun: async ({ run_id }) => ({
          data: { jobs: state.jobs.get(String(run_id)) || [] }
        })
      }
    }
  };
  return { github, state };
}

function request(overrides = {}) {
  return {
    taskId: "issue-201",
    executionId: "exec-201-a",
    workflowRunId: "1001",
    branch: "feat/task-201",
    sourceSha: "b".repeat(64),
    writeSet: ["src/a.js"],
    sharedResources: [],
    ...overrides
  };
}

test("operational authority rejects every ref except the production agent-leases ref", async () => {
  const { github, state } = fakeGithub();
  const core = { setOutput() {}, info() {} };
  await assert.rejects(
    authority.runAuthority({
      github,
      core,
      context: { repo: { owner: "owner", repo: "repo" }, runId: 1001 },
      inputs: {
        operation: "acquire",
        workflow_run_id: "1001",
        registry_ref: "agent-leases-test-1001"
      }
    }),
    /restricted to the agent-leases state ref/
  );
  assert.equal(state.refs.size, 0);
});

test("reusable workflow defaults match the tested lease authority timing constants", () => {
  const workflow = fs.readFileSync(
    path.join(__dirname, "../.github/workflows/agent-lease-authority.yml"),
    "utf8"
  );
  assert.ok(workflow.includes(
    `ttl_seconds:
        required: false
        type: number
        default: ${authority.DEFAULT_TTL_SECONDS}`
  ));
  assert.ok(workflow.includes(
    `renew_seconds:
        required: false
        type: number
        default: ${authority.DEFAULT_RENEW_SECONDS}`
  ));
  assert.ok(workflow.includes(
    `poll_seconds:
        required: false
        type: number
        default: ${authority.DEFAULT_POLL_SECONDS}`
  ));
  assert.ok(workflow.includes("      - main\n"));
});

test("authority lease TTL remains inside the registry's accepted bounds", () => {
  assert.ok(authority.DEFAULT_TTL_SECONDS >= registry.MIN_TTL_SECONDS);
  assert.ok(authority.DEFAULT_TTL_SECONDS <= registry.MAX_TTL_SECONDS);
});

test("watcher timing defaults are conservative for shared API quota", () => {
  assert.equal(authority.DEFAULT_TTL_SECONDS, 1800);
  assert.equal(authority.DEFAULT_RENEW_SECONDS, 600);
  assert.equal(authority.DEFAULT_POLL_SECONDS, 300);
  assert.ok(authority.DEFAULT_RENEW_SECONDS < authority.DEFAULT_TTL_SECONDS,
    "renewal must occur before the lease can expire");
  assert.ok(authority.DEFAULT_POLL_SECONDS < authority.DEFAULT_RENEW_SECONDS,
    "the watcher must poll more frequently than it renews");
  assert.ok(authority.DEFAULT_RENEW_SECONDS + authority.DEFAULT_POLL_SECONDS < authority.DEFAULT_TTL_SECONDS,
    "renewal plus one polling interval must leave expiry headroom");
});

test("state ref names are restricted to production and numeric test refs", () => {
  assert.equal(authority.stateRefName(undefined), "agent-leases");
  assert.equal(authority.stateRefName("agent-leases-test-12345"), "agent-leases-test-12345");
  assert.throws(() => authority.stateRefName("main"), /only the production/);
  assert.throws(() => authority.stateRefName("agent-leases-test-abc"), /numeric workflow run ID/);
});

test("only the two observed GitHub 422 non-fast-forward responses are retriable", () => {
  assert.equal(authority.isNonFastForward({ status: 422, message: "Update is not a fast forward" }), true);
  assert.equal(authority.isNonFastForward({ status: 422, message: "Reference cannot be updated" }), true);
  assert.equal(authority.isNonFastForward({ status: 422, message: "Reference already exists" }), false);
  assert.equal(authority.isNonFastForward({ status: 403, message: "API rate limit exceeded" }), false);
});

test("first acquire initializes a state-only registry ref and persists a single JSON file", async () => {
  const { github, state } = fakeGithub();
  const result = await authority.acquireLease(github, "owner", "repo", "agent-leases-test-1001", request(), {
    now: "2026-12-15T00:00:00.000Z"
  });
  assert.equal(result.acquired, true);
  assert.equal(result.lease.fencingToken, 1);
  const refSha = state.refs.get("heads/agent-leases-test-1001");
  const commit = state.commits.get(refSha);
  const entries = state.trees.get(commit.tree.sha);
  assert.deepEqual(entries.map(item => item.path), ["registry.json"]);
  const registry = await authority.readRegistry(github, "owner", "repo", "agent-leases-test-1001");
  assert.equal(registry.registry.activeLeases.length, 1);
});

test("concurrent overlapping acquisitions serialize to exactly one lease", async () => {
  const { github } = fakeGithub();
  const [left, right] = await Promise.all([
    authority.acquireLease(github, "owner", "repo", "agent-leases-test-1002", request({
      taskId: "issue-202", executionId: "exec-202-a", workflowRunId: "1002"
    }), { now: "2026-12-15T00:00:00.000Z" }),
    authority.acquireLease(github, "owner", "repo", "agent-leases-test-1002", request({
      taskId: "issue-203", executionId: "exec-203-a", workflowRunId: "1003"
    }), { now: "2026-12-15T00:00:00.000Z" })
  ]);
  assert.equal([left, right].filter(item => item.acquired).length, 1);
  assert.equal([left, right].filter(item => !item.acquired && item.reason === "write_set_overlap").length, 1);
  const registry = await authority.readRegistry(github, "owner", "repo", "agent-leases-test-1002");
  assert.equal(registry.registry.activeLeases.length, 1);
});

test("concurrent disjoint acquisitions both survive CAS retry and coexist", async () => {
  const { github } = fakeGithub();
  const [left, right] = await Promise.all([
    authority.acquireLease(github, "owner", "repo", "agent-leases-test-1003", request({
      taskId: "issue-204", executionId: "exec-204-a", workflowRunId: "1004",
      writeSet: ["src/a.js"]
    }), { now: "2026-12-15T00:00:00.000Z" }),
    authority.acquireLease(github, "owner", "repo", "agent-leases-test-1003", request({
      taskId: "issue-205", executionId: "exec-205-a", workflowRunId: "1005",
      writeSet: ["src/b.js"]
    }), { now: "2026-12-15T00:00:00.000Z" })
  ]);
  assert.equal(left.acquired, true);
  assert.equal(right.acquired, true);
  const registry = await authority.readRegistry(github, "owner", "repo", "agent-leases-test-1003");
  assert.equal(registry.registry.activeLeases.length, 2);
  assert.deepEqual(registry.registry.activeLeases.map(item => item.fencingToken).sort(), [1, 2]);
});

test("overlap takeover requires the exact completed owner run and expired lease", async () => {
  const { github, state } = fakeGithub();
  const first = await authority.acquireLease(github, "owner", "repo", "agent-leases-test-1004", request({
    taskId: "issue-206", executionId: "exec-206-a", workflowRunId: "1006"
  }), { now: "2026-12-15T00:00:00.000Z", ttlSeconds: 60 });
  state.runs.set("1006", { status: "completed", conclusion: "success" });
  const second = await authority.acquireLease(github, "owner", "repo", "agent-leases-test-1004", request({
    taskId: "issue-207", executionId: "exec-207-a", workflowRunId: "1007"
  }), { now: "2026-12-15T00:01:01.000Z", ttlSeconds: 60 });
  assert.equal(first.acquired, true);
  assert.equal(second.acquired, true);
  assert.equal(second.reason, "verified_expired_lease_takeover");
  assert.equal(second.lease.fencingToken, 2);
  const registry = await authority.readRegistry(github, "owner", "repo", "agent-leases-test-1004");
  assert.equal(registry.registry.activeLeases.length, 1);
  assert.deepEqual(registry.registry.audit.map(item => item.operation), ["acquire", "takeover", "acquire"]);
});

test("expired lease is not taken over while its owner workflow is still running", async () => {
  const { github, state } = fakeGithub();
  await authority.acquireLease(github, "owner", "repo", "agent-leases-test-1005", request({
    taskId: "issue-208", executionId: "exec-208-a", workflowRunId: "1008"
  }), { now: "2026-12-15T00:00:00.000Z", ttlSeconds: 60 });
  state.runs.set("1008", { status: "in_progress", conclusion: null });
  const result = await authority.acquireLease(github, "owner", "repo", "agent-leases-test-1005", request({
    taskId: "issue-209", executionId: "exec-209-a", workflowRunId: "1009"
  }), { now: "2026-12-15T00:01:01.000Z", ttlSeconds: 60 });
  assert.equal(result.acquired, false);
  assert.equal(result.reason, "owner_run_not_terminal");
});

test("renew and release persist exact fencing-token transitions", async () => {
  const { github } = fakeGithub();
  const acquired = await authority.acquireLease(github, "owner", "repo", "agent-leases-test-1006", request({
    taskId: "issue-210", executionId: "exec-210-a", workflowRunId: "1010"
  }), { now: "2026-12-15T00:00:00.000Z" });
  const renewed = await authority.renewLease(github, "owner", "repo", "agent-leases-test-1006", acquired.lease.leaseId, acquired.lease.fencingToken, {
    now: "2026-12-15T00:01:00.000Z"
  });
  assert.equal(renewed.lease.fencingToken, acquired.lease.fencingToken);
  const released = await authority.releaseLease(github, "owner", "repo", "agent-leases-test-1006", acquired.lease.leaseId, acquired.lease.fencingToken, {
    now: "2026-12-15T00:02:00.000Z"
  });
  assert.equal(released.released, true);
  const registry = await authority.readRegistry(github, "owner", "repo", "agent-leases-test-1006");
  assert.equal(registry.registry.activeLeases.length, 0);
  assert.deepEqual(registry.registry.audit.map(item => item.operation), ["acquire", "renew", "release"]);
});

test("watcher releases only after the named execution job completes", async () => {
  const { github, state } = fakeGithub();
  const acquired = await authority.acquireLease(github, "owner", "repo", "agent-leases-test-1007", request({
    taskId: "issue-211", executionId: "exec-211-a", workflowRunId: "1011"
  }), { now: new Date().toISOString() });
  state.jobs.set("1011", [{ name: "Execute isolated task", status: "completed", conclusion: "success" }]);
  const watched = await authority.watchLease(github, "owner", "repo", "agent-leases-test-1007", {
    workflowRunId: "1011",
    leaseId: acquired.lease.leaseId,
    fencingToken: acquired.lease.fencingToken,
    executeJobName: "Execute isolated task",
    pollSeconds: 0
  });
  assert.equal(watched.released, true);
  const registry = await authority.readRegistry(github, "owner", "repo", "agent-leases-test-1007");
  assert.equal(registry.registry.activeLeases.length, 0);
});

test("test registry cleanup refuses active leases and deletes an empty test ref", async () => {
  const { github } = fakeGithub();
  await authority.acquireLease(github, "owner", "repo", "agent-leases-test-1008", request({
    taskId: "issue-212", executionId: "exec-212-a", workflowRunId: "1012"
  }));
  await assert.rejects(
    authority.cleanupTestRef(github, "owner", "repo", "agent-leases-test-1008"),
    /active leases remain/
  );
  const registry = await authority.readRegistry(github, "owner", "repo", "agent-leases-test-1008");
  const active = registry.registry.activeLeases[0];
  await authority.releaseLease(github, "owner", "repo", "agent-leases-test-1008", active.leaseId, active.fencingToken);
  const cleaned = await authority.cleanupTestRef(github, "owner", "repo", "agent-leases-test-1008");
  assert.equal(cleaned.cleaned, true);
  assert.equal(cleaned.alreadyAbsent, false);
  assert.equal((await authority.readRegistry(github, "owner", "repo", "agent-leases-test-1008")), null);
});



test("stale-owner takeover workflow parses as YAML on CI", () => {
  const workflowPath = path.join(__dirname, "../.github/workflows/agent-lease-takeover-probe.yml");
  try {
    execFileSync("ruby", ["-e", "require 'yaml'; YAML.load_file(ARGV.fetch(0))", workflowPath], { stdio: "pipe" });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
});

test("stale-owner takeover probe is owner-only, fixed-scope, and delegates all writes", () => {
  const workflow = fs.readFileSync(
    path.join(__dirname, "../.github/workflows/agent-lease-takeover-probe.yml"),
    "utf8"
  );
  assert.match(workflow, /types: \[opened\]/);
  assert.match(workflow, /group: agent-lease-takeover-probe/);
  assert.match(workflow, /name: Require globally empty active lease set before seed mutation/);
  assert.ok(workflow.includes("(registry.activeLeases || []).length !== 0"));
  assert.match(workflow, /name: Read-only exact seed preflight before authority mutation/);
  assert.match(workflow, /seed\.expiresAt !== seedExpiresAt/);
  assert.match(workflow, /needs: \[prepare_takeover, preflight_takeover\]/);
  assert.match(workflow, /active\.length !== 1/);
  assert.match(workflow, /acquireIndex !== takeoverIndex \+ 1/);
  assert.match(workflow, /activeAfterRelease\.length !== 0/);
  assert.match(workflow, /ordered\.some/);
  assert.match(workflow, /github\.actor == github\.repository_owner/);
  assert.match(workflow, /github\.event\.issue\.user\.login == github\.repository_owner/);
  assert.match(workflow, /agent-leases-takeover-probe/);
  assert.match(workflow, /ttl_seconds: 60/);
  assert.match(workflow, /ttl_seconds: 1800/);
  assert.match(workflow, /operation: acquire/);
  assert.match(workflow, /operation: release/);
  assert.match(workflow, /name: Verify the seed lease remains active after acquisition/);
  assert.match(workflow, /needs: acquire_seed/);
  assert.match(workflow, /process\.env\.ACQUIRED !== "true"/);
  assert.match(workflow, /activeLeases/);
  assert.match(workflow, /core\.summary/);
  assert.match(workflow, /workflowRunId: String\(context\.runId\)/);
  assert.match(workflow, /expiresAt: lease\.expiresAt/);
  assert.match(workflow, /sleep 75/);
  assert.match(workflow, /verified_expired_lease_takeover/);
  assert.match(workflow, /event\.operation === "takeover"/);
  assert.match(workflow, /event\.operation === "acquire"/);
  assert.match(workflow, /event\.operation === "release"/);
  assert.match(workflow, /needs\.acquire_takeover\.outputs\.acquired == 'true'/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /contents: write/);
  assert.doesNotMatch(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /inputs\.resource/);
  assert.doesNotMatch(workflow, /inputs\.ttl_seconds/);
  const seedSection = workflow.split("  acquire_seed:")[1].split("  prepare_takeover:")[0];
  assert.doesNotMatch(seedSection, /operation: release|operation: watch/);
});
