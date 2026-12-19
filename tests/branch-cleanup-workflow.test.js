"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { evaluateBranchDeletion, cleanupMergedPullRequest } = require("../scripts/branch-cleanup.js");

const repo = "Afthen/wallet-money-tracker";
function pullRequest(overrides = {}) {
  return {
    number: 671,
    state: "closed",
    merged: true,
    head: { ref: "feature/example", sha: "a".repeat(40), repo: { full_name: repo } },
    ...overrides
  };
}

test("deletes only a same-repository merged PR branch with exact SHA and no open reuse", () => {
  const result = evaluateBranchDeletion({
    pullRequest: pullRequest(),
    repositoryFullName: repo,
    defaultBranch: "main",
    currentBranchSha: "a".repeat(40),
    branchProtected: false,
    otherOpenPullRequests: []
  });
  assert.deepEqual(result, { status: "eligible", ref: "heads/feature/example", sha: "a".repeat(40) });
});

test("fails closed for unmerged PRs, forks, default branch, protected/unknown protection, changed SHA, and reused refs", () => {
  const base = {
    pullRequest: pullRequest(),
    repositoryFullName: repo,
    defaultBranch: "main",
    currentBranchSha: "a".repeat(40),
    branchProtected: false,
    otherOpenPullRequests: []
  };
  const cases = [
    [{ pullRequest: pullRequest({ merged: false }) }, "pull-request-not-merged"],
    [{ pullRequest: pullRequest({ head: { ref: "feature/example", sha: "a".repeat(40), repo: { full_name: "fork/other" } } }) }, "head-is-not-same-repository"],
    [{ pullRequest: pullRequest({ head: { ref: "main", sha: "a".repeat(40), repo: { full_name: repo } } }) }, "default-or-missing-branch"],
    [{ branchProtected: true }, "branch-protection-not-confirmed-absent"],
    [{ branchProtected: null }, "branch-protection-not-confirmed-absent"],
    [{ currentBranchSha: "b".repeat(40) }, "head-sha-changed"],
    [{ otherOpenPullRequests: [{ number: 700, state: "open", head: { ref: "feature/example", repo: { full_name: repo } } }] }, "another-open-pull-request-uses-branch"]
  ];
  for (const [overrides, reason] of cases) {
    const result = evaluateBranchDeletion({ ...base, ...overrides });
    assert.equal(result.status, "skipped", reason);
    assert.equal(result.reason, reason);
  }
});

test("rechecks the exact branch SHA and open-PR reuse immediately before deleting the ref", async () => {
  let branchReads = 0;
  let listReads = 0;
  const listArgs = [];
  const deleted = [];
  const github = {
    rest: {
      pulls: {
        get: async () => ({ data: pullRequest() }),
        list: async args => {
          listReads += 1;
          listArgs.push(args);
          return { data: [] };
        }
      },
      repos: {
        get: async () => ({ data: { default_branch: "main" } }),
        getBranch: async () => {
          branchReads += 1;
          return { data: { commit: { sha: "a".repeat(40) }, protected: false } };
        },
      },
      git: { deleteRef: async args => { deleted.push(args); return { status: 204 }; } }
    }
  };
  const result = await cleanupMergedPullRequest({ github, owner: "Afthen", repo: "wallet-money-tracker", pullRequestNumber: 624 });
  assert.equal(result.status, "deleted");
  assert.equal(branchReads, 2);
  assert.equal(listReads, 2);
  assert.equal(listArgs[0].head, "Afthen:feature/example");
  assert.deepEqual(deleted, [{ owner: "Afthen", repo: "wallet-money-tracker", ref: "heads/feature/example" }]);
});

test("does not delete when branch protection status cannot be confirmed", async () => {
  let deleted = false;
  const github = {
    rest: {
      pulls: { get: async () => ({ data: pullRequest() }) },
      repos: {
        get: async () => ({ data: { default_branch: "main" } }),
        getBranch: async () => ({ data: { commit: { sha: "a".repeat(40) } } }),
      },
      git: { deleteRef: async () => { deleted = true; } }
    }
  };
  const result = await cleanupMergedPullRequest({ github, owner: "Afthen", repo: "wallet-money-tracker", pullRequestNumber: 624 });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "branch-protection-not-confirmed-absent");
  assert.equal(deleted, false);
});


test("does not delete if the branch SHA changes between the eligibility check and deletion", async () => {
  let branchReads = 0;
  let deleted = false;
  const github = {
    rest: {
      pulls: { get: async () => ({ data: pullRequest() }), list: async () => ({ data: [] }) },
      repos: {
        get: async () => ({ data: { default_branch: "main" } }),
        getBranch: async () => {
          branchReads += 1;
          return { data: { commit: { sha: branchReads === 1 ? "a".repeat(40) : "b".repeat(40) }, protected: false } };
        },
      },
      git: { deleteRef: async () => { deleted = true; } }
    }
  };
  const result = await cleanupMergedPullRequest({ github, owner: "Afthen", repo: "wallet-money-tracker", pullRequestNumber: 624 });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "head-sha-changed-before-delete");
  assert.equal(deleted, false);
});

test("does not delete if another PR starts using the branch before the final check", async () => {
  let listReads = 0;
  let deleted = false;
  const github = {
    rest: {
      pulls: {
        get: async () => ({ data: pullRequest() }),
        list: async () => {
          listReads += 1;
          return { data: listReads === 1 ? [] : [{ number: 700, state: "open", head: { ref: "feature/example", repo: { full_name: repo } } }] };
        }
      },
      repos: {
        get: async () => ({ data: { default_branch: "main" } }),
        getBranch: async () => ({ data: { commit: { sha: "a".repeat(40) }, protected: false } }),
      },
      git: { deleteRef: async () => { deleted = true; } }
    }
  };
  const result = await cleanupMergedPullRequest({ github, owner: "Afthen", repo: "wallet-money-tracker", pullRequestNumber: 624 });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "another-open-pull-request-uses-branch");
  assert.equal(deleted, false);
});

test("does not delete if branch protection becomes active before the final check", async () => {
  let branchReads = 0;
  let deleted = false;
  const github = {
    rest: {
      pulls: { get: async () => ({ data: pullRequest() }), list: async () => ({ data: [] }) },
      repos: {
        get: async () => ({ data: { default_branch: "main" } }),
        getBranch: async () => {
          branchReads += 1;
          return { data: { commit: { sha: "a".repeat(40) }, protected: branchReads === 1 ? false : true } };
        }
      },
      git: { deleteRef: async () => { deleted = true; } }
    }
  };
  const result = await cleanupMergedPullRequest({ github, owner: "Afthen", repo: "wallet-money-tracker", pullRequestNumber: 671 });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "branch-protection-not-confirmed-absent");
  assert.equal(deleted, false);
});

test("does not delete if the branch disappears before the final check", async () => {
  let branchReads = 0;
  let deleted = false;
  const github = {
    rest: {
      pulls: { get: async () => ({ data: pullRequest() }), list: async () => ({ data: [] }) },
      repos: {
        get: async () => ({ data: { default_branch: "main" } }),
        getBranch: async () => {
          branchReads += 1;
          if (branchReads === 2) throw Object.assign(new Error("Not Found"), { status: 404 });
          return { data: { commit: { sha: "a".repeat(40) }, protected: false } };
        }
      },
      git: { deleteRef: async () => { deleted = true; } }
    }
  };
  const result = await cleanupMergedPullRequest({ github, owner: "Afthen", repo: "wallet-money-tracker", pullRequestNumber: 671 });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "branch-no-longer-exists");
  assert.equal(deleted, false);
});

test("workflow grants only the required read/write scopes and runs only on merged close or owner dispatch", () => {
  const workflow = fs.readFileSync(path.resolve(__dirname, "../.github/workflows/delete-merged-branch.yml"), "utf8");
  assert.match(workflow, /pull_request:\s*\n\s*types: \[closed\]/);
  assert.match(workflow, /workflow_dispatch:/);\n  assert.match(workflow, /pull_request_number:[\\s\\S]*required: true[\\s\\S]*type: number/);
  assert.match(workflow, /github.event.pull_request.merged == true/);
  assert.match(workflow, /github.actor == github.repository_owner/);
  assert.match(workflow, /contents: write/);
  assert.match(workflow, /pull-requests: read/);
  assert.doesNotMatch(workflow, /issues: write|actions: write|id-token: write|secrets:/);
  assert.match(workflow, /scripts\/branch-cleanup.js/);
});
