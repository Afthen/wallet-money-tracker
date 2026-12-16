"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const authority = require("../scripts/agent-lease-authority");
const registry = require("../scripts/agent-lease-registry");
const commitRunner = require("../scripts/agent-workspace/commit-apply-runner");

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
          const key = refKey(ref);
          const sha = state.refs.get(key) || (key === "heads/feat/task-201" ? "b".repeat(64) : null);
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



test("commit writer parses one owner task metadata block and rejects malformed metadata", () => {
  const task = {
    schemaVersion: 1, issue: 508, readiness: "active",
    writeSet: ["scripts/agent-workspace/commit-apply.js"],
    checkpoint: { branch: "feat/508-lease-held-commit-apply", base: "a".repeat(64) }
  };
  const body = "Task\n<!-- agent-task:v1 -->\n\x60\x60\x60json\n" + JSON.stringify(task, null, 2) + "\n\x60\x60\x60\n<!-- /agent-task:v1 -->";
  assert.deepEqual(commitRunner.parseTaskMetadata(body), task);
  assert.throws(() => commitRunner.parseTaskMetadata("no metadata"), /exactly one/);
  assert.throws(() => commitRunner.parseTaskMetadata(body + body), /exactly one/);
  assert.throws(() => commitRunner.parseTaskMetadata(body.replace('"schemaVersion": 1', '"schemaVersion": 2')), /version 1/);
});

test("commit writer requires exact active lease identity, reservation, fencing token and expiry", () => {
  const request = registry.normalizeRequest({
    taskId: "issue-508", executionId: "exec-508-1", workflowRunId: "12345",
    branch: "feat/508-lease-held-commit-apply", sourceSha: "a".repeat(64),
    targetBranchSha: "b".repeat(64),
    writeSet: ["scripts/agent-workspace/commit-apply.js"], sharedResources: []
  });
  const acquired = registry.acquire(registry.createEmptyRegistry("2026-12-16T13:00:00.000Z"), request, {
    now: "2026-12-16T13:00:00.000Z", ttlSeconds: 1800
  });
  const entry = acquired.lease;
  const input = {
    leaseId: entry.leaseId, fencingToken: entry.fencingToken, issue: 508,
    executionId: "exec-508-1", runId: "12345", branch: entry.branch,
    writeSet: entry.writeSet, now: "2026-12-16T13:10:00.000Z"
  };
  assert.equal(commitRunner.assertActiveLease(acquired.registry, input).leaseId, entry.leaseId);
  assert.throws(() => commitRunner.assertActiveLease(acquired.registry, { ...input, fencingToken: 2 }), /identity/);
  assert.throws(() => commitRunner.assertActiveLease(acquired.registry, { ...input, writeSet: ["docs/other.md"] }), /identity/);
  assert.throws(() => commitRunner.assertActiveLease(acquired.registry, { ...input, now: "2026-12-16T14:00:00.000Z" }), /identity/);
});

test("commit writer rejects ZIP traversal, absolute paths and symbolic links before extraction", () => {
  const traversal = (command, args) => {
    if (args[0] === "-Z") return "request.json\n../escape";
    throw new Error("unsafe archive must not be extracted");
  };
  assert.throws(() => commitRunner.safeExtractArchive("artifact.zip", "output", traversal), /traversal|relative POSIX/);
  const absolute = (command, args) => args[0] === "-Z" ? "/tmp/escape" : "";
  assert.throws(() => commitRunner.safeExtractArchive("artifact.zip", "output", absolute), /absolute path/);
  const symlink = (command, args) => {
    if (args[0] === "-Z") return "request.json";
    if (args[0] === "-l") return "lrwxrwxrwx 1 runner runner 4 Dec 16 13:00 link -> /tmp";
    throw new Error("symlink archive must not be extracted");
  };
  assert.throws(() => commitRunner.safeExtractArchive("artifact.zip", "output", symlink), /symbolic link/);
});

test("commit writer is separate, owner-gated and least-privilege; lease watcher waits for it", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../.github/workflows/agent-workspace.yml"), "utf8");
  const start = workflow.indexOf("\n  commit_apply:");
  const end = workflow.indexOf("\n  execute:", start);
  const writer = workflow.slice(start, end);
  assert.match(writer, /name: Apply verified workspace commit/);
  assert.match(writer, /contents: write/);
  assert.match(writer, /actions: read/);
  assert.match(writer, /issues: read/);
  assert.doesNotMatch(writer, /pull-requests: write|id-token: write|deployments: write|secrets:/);
  assert.ok(writer.includes("github.actor == github.repository_owner"));
  assert.ok(writer.includes("needs.lease_acquire.outputs.acquired == 'true'"));
  assert.ok(writer.includes("needs.execute.result == 'success'"));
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

test("commit writer revalidates lease and target ref immediately before a normal fast-forward push", () => {
  const runner = fs.readFileSync(path.join(__dirname, "../scripts/agent-workspace/commit-apply-runner.js"), "utf8");
  const revalidate = runner.indexOf("assertActiveLease(latestRegistry");
  const refCheck = runner.indexOf("if (latestRef.object?.sha !== targetBranchSha)");
  const push = runner.indexOf('command("git", ["-C", workspace, "push", "origin"');
  assert.ok(revalidate >= 0 && refCheck > revalidate && push > refCheck);
  assert.doesNotMatch(runner.slice(push, runner.indexOf("\n", push)), /--force/);
  assert.ok(runner.includes("confirmedRef.object?.sha !== commitSha"));
});
