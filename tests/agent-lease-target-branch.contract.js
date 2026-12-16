"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const authority = require("../scripts/agent-lease-authority");

function fakeGithub(branches = {}) {
  const refs = new Map(Object.entries(branches).map(([name, sha]) => ["heads/" + name, sha]));
  const commits = new Map();
  const trees = new Map();
  const blobs = new Map();
  let sequence = 0;
  let getRefCalls = 0;
  const next = kind => kind + "-" + (++sequence);
  const key = ref => ref.startsWith("refs/") ? ref.slice("refs/".length) : ref;
  const github = {
    rest: {
      git: {
        getRef: async ({ ref }) => {
          if (!key(ref).startsWith("heads/agent-leases-test-")) getRefCalls += 1;
          const sha = refs.get(key(ref));
          if (!sha) throw Object.assign(new Error("Not Found"), { status: 404 });
          return { data: { object: { sha } } };
        },
        getCommit: async ({ commit_sha }) => {
          const value = commits.get(commit_sha);
          if (!value) throw Object.assign(new Error("Not Found"), { status: 404 });
          return { data: value };
        },
        getTree: async ({ tree_sha }) => ({ data: { tree: structuredClone(trees.get(tree_sha) || []), truncated: false } }),
        createBlob: async ({ content }) => {
          const sha = next("blob");
          blobs.set(sha, content);
          return { data: { sha } };
        },
        createTree: async ({ base_tree, tree }) => {
          const entries = base_tree ? structuredClone(trees.get(base_tree) || []) : [];
          for (const entry of tree) {
            const index = entries.findIndex(item => item.path === entry.path);
            if (index >= 0) entries[index] = structuredClone(entry);
            else entries.push(structuredClone(entry));
          }
          const sha = next("tree");
          trees.set(sha, entries);
          return { data: { sha } };
        },
        createCommit: async ({ message, tree, parents = [] }) => {
          const sha = next("commit");
          commits.set(sha, { sha, message, tree: { sha: tree }, parents: parents.map(parent => ({ sha: parent })) });
          return { data: { sha } };
        },
        createRef: async ({ ref, sha }) => {
          const name = key(ref);
          if (refs.has(name)) throw Object.assign(new Error("Reference already exists"), { status: 422 });
          refs.set(name, sha);
          return { data: { ref, object: { sha } } };
        },
        updateRef: async ({ ref, sha, force }) => {
          const name = key(ref);
          const current = refs.get(name);
          const candidate = commits.get(sha);
          if (!current || !candidate) throw Object.assign(new Error("Not Found"), { status: 404 });
          if (!force && !candidate.parents.some(parent => parent.sha === current)) {
            throw Object.assign(new Error("Update is not a fast forward"), { status: 422 });
          }
          refs.set(name, sha);
          return { data: { ref, object: { sha } } };
        }
      },
      repos: {
        getContent: async ({ path, ref }) => {
          const commit = commits.get(ref);
          const entry = (trees.get(commit.tree.sha) || []).find(item => item.path === path);
          if (!entry) throw Object.assign(new Error("Not Found"), { status: 404 });
          return { data: { type: "file", encoding: "base64", content: Buffer.from(blobs.get(entry.sha), "utf8").toString("base64") } };
        }
      }
    }
  };
  return { github, refs, getRefCalls: () => getRefCalls };
}

function request(branch = "feat/task-403") {
  return {
    taskId: "issue-403",
    executionId: "exec-403-target-branch",
    workflowRunId: "700403",
    branch,
    sourceSha: "a".repeat(64),
    targetBranchSha: "b".repeat(64),
    writeSet: ["scripts/agent-lease-registry.js"],
    sharedResources: []
  };
}

test("lease authority binds sourceSha separately from the live targetBranchSha", async () => {
  const sourceSha = "a".repeat(64);
  const targetBranchSha = "c".repeat(64);
  const { github } = fakeGithub({ "feat/task-403": targetBranchSha });
  const result = await authority.acquireLease(github, "owner", "repo", "agent-leases-test-700403", request(), {
    now: "2026-12-16T08:00:00.000Z"
  });
  assert.equal(result.acquired, true);
  assert.equal(result.lease.sourceSha, sourceSha);
  assert.equal(result.lease.targetBranchSha, targetBranchSha);
  assert.notEqual(result.lease.sourceSha, result.lease.targetBranchSha);
});

test("lease authority fails closed before registry mutation when the target branch is absent", async () => {
  const { github, refs } = fakeGithub();
  await assert.rejects(
    authority.acquireLease(github, "owner", "repo", "agent-leases-test-700404", request("feat/missing"), {
      now: "2026-12-16T08:00:00.000Z"
    }),
    /Not Found/
  );
  assert.equal(refs.has("heads/agent-leases-test-700404"), false);
});

test("resource-only leases do not resolve a physical task branch", async () => {
  const { github, refs, getRefCalls } = fakeGithub();
  const resourceRequest = request("feat/logical-probe");
  resourceRequest.writeSet = [];
  resourceRequest.sharedResources = ["agent-lease-takeover-probe"];
  resourceRequest.targetBranchSha = null;
  const result = await authority.acquireLease(github, "owner", "repo", "agent-leases-test-700405", resourceRequest, {
    now: "2026-12-16T08:00:00.000Z"
  });
  assert.equal(result.acquired, true);
  assert.equal(result.lease.targetBranchSha, null);
  assert.equal(getRefCalls(), 0);
  assert.equal(refs.has("heads/agent-leases-test-700405"), false);
});

test("resource-only leases reject a physical target SHA", () => {
  const resourceRequest = request("feat/logical-probe");
  resourceRequest.writeSet = [];
  resourceRequest.sharedResources = ["agent-lease-takeover-probe"];
  assert.throws(() => require("../scripts/agent-lease-registry").normalizeRequest(resourceRequest), /resource-only leases/);
});
