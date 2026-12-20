"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { selectMergedPullRequestCandidates } = require("../scripts/branch-cleanup-batch.js");

function pr(number, ref, sha, mergedAt, repo = "Afthen/wallet-money-tracker") {
  return {
    number,
    merged_at: mergedAt,
    head: { ref, sha, repo: { full_name: repo } }
  };
}

test("batch candidates contain only same-repository merged PR branches", () => {
  const candidates = selectMergedPullRequestCandidates({
    repositoryFullName: "Afthen/wallet-money-tracker",
    defaultBranch: "main",
    pullRequests: [
      pr(1, "main", "a", "2026-01-01"),
      pr(2, "feat/2-a", "b", null),
      pr(3, "feat/3-fork", "c", "2026-01-03", "someone/fork"),
      pr(4, "feat/4-done", "d", "2026-01-04")
    ]
  });
  assert.deepEqual(candidates.map(item => item.number), [4]);
});

test("reused branch refs select only the newest merged PR head", () => {
  const candidates = selectMergedPullRequestCandidates({
    repositoryFullName: "Afthen/wallet-money-tracker",
    defaultBranch: "main",
    pullRequests: [
      pr(10, "feat/reused", "old", "2026-02-01"),
      pr(11, "feat/reused", "new", "2026-02-02"),
      pr(12, "fix/other", "other", "2026-02-01")
    ]
  });
  assert.deepEqual(candidates.map(item => item.number), [11, 12]);
});

test("batch size is bounded to prevent accidental unbounded deletion runs", () => {
  assert.throws(() => selectMergedPullRequestCandidates({
    repositoryFullName: "Afthen/wallet-money-tracker",
    defaultBranch: "main",
    pullRequests: [],
    maxBranches: 501
  }), /1 through 500/);
});


test("dry-run previews exact merged branch heads without deleting refs", async () => {
  const merged = pr(20, "feat/20-done", "exact-sha", "2026-03-01");
  const calls = [];
  const github = {
    paginate: async () => [merged],
    rest: {
      repos: {
        get: async () => ({ data: { default_branch: "main" } }),
        getBranch: async () => ({ data: { commit: { sha: "exact-sha" }, protected: false } })
      },
      pulls: {
        list: async () => ({ data: [] })
      },
      git: {
        deleteRef: async args => { calls.push(args); }
      }
    }
  };
  const { runBatchCleanup } = require("../scripts/branch-cleanup-batch.js");
  const result = await runBatchCleanup({
    github,
    owner: "Afthen",
    repo: "wallet-money-tracker",
    dryRun: true
  });
  assert.deepEqual(result.counts, { eligible: 1 });
  assert.equal(result.results[0].branch, "feat/20-done");
  assert.deepEqual(calls, []);
});

test("dry-run retains protected branches", async () => {
  const merged = pr(21, "feat/21-protected", "exact-sha", "2026-03-02");
  const github = {
    paginate: async () => [merged],
    rest: {
      repos: {
        get: async () => ({ data: { default_branch: "main" } }),
        getBranch: async () => ({ data: { commit: { sha: "exact-sha" }, protected: true } })
      },
      pulls: { list: async () => ({ data: [] }) }
    }
  };
  const { runBatchCleanup } = require("../scripts/branch-cleanup-batch.js");
  const result = await runBatchCleanup({
    github,
    owner: "Afthen",
    repo: "wallet-money-tracker",
    dryRun: true
  });
  assert.deepEqual(result.counts, { skipped: 1 });
  assert.equal(result.results[0].reason, "branch-protection-not-confirmed-absent");
});


test("dry-run retains a branch whose live tip differs from the merged PR head", async () => {
  const merged = pr(22, "feat/22-moved", "merged-sha", "2026-03-03");
  const github = {
    paginate: async () => [merged],
    rest: {
      repos: {
        get: async () => ({ data: { default_branch: "main" } }),
        getBranch: async () => ({ data: { commit: { sha: "newer-sha" }, protected: false } })
      },
      pulls: { list: async () => ({ data: [] }) }
    }
  };
  const { runBatchCleanup } = require("../scripts/branch-cleanup-batch.js");
  const result = await runBatchCleanup({
    github, owner: "Afthen", repo: "wallet-money-tracker", dryRun: true
  });
  assert.deepEqual(result.counts, { skipped: 1 });
  assert.equal(result.results[0].reason, "head-sha-changed");
});

test("dry-run retains branches referenced by another open pull request", async () => {
  const merged = pr(23, "feat/23-reused", "same-sha", "2026-03-04");
  const openPr = {
    number: 24,
    state: "open",
    head: { ref: "feat/23-reused", repo: { full_name: "Afthen/wallet-money-tracker" } }
  };
  const github = {
    paginate: async () => [merged],
    rest: {
      repos: {
        get: async () => ({ data: { default_branch: "main" } }),
        getBranch: async () => ({ data: { commit: { sha: "same-sha" }, protected: false } })
      },
      pulls: { list: async () => ({ data: [openPr] }) }
    }
  };
  const { runBatchCleanup } = require("../scripts/branch-cleanup-batch.js");
  const result = await runBatchCleanup({
    github, owner: "Afthen", repo: "wallet-money-tracker", dryRun: true
  });
  assert.deepEqual(result.counts, { skipped: 1 });
  assert.equal(result.results[0].reason, "another-open-pull-request-uses-branch");
});


test("PR-comment cleanup scans the full bounded merged-PR backlog", () => {
  const workflow = fs.readFileSync(require.resolve("../.github/workflows/mass-finished-branch-cleanup.yml"), "utf8");
  assert.ok(workflow.includes("MAX_BRANCHES: ${{ github.event_name == 'workflow_dispatch' && inputs.max_branches || '500' }}"));
  assert.ok(workflow.includes("default: 200"));
  assert.ok(workflow.includes("Maximum unique merged-PR branches to inspect (1-500)"));
});
