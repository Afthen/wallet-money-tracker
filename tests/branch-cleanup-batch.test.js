"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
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
