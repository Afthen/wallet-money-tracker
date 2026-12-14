"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  REPOSITORY_QUERY,
  captureRepositorySnapshot,
  trackedPullRequestNumbers,
  listPullRequestCommits
} = require("../scripts/github-task-snapshot");

const HEAD = "b".repeat(64);
const MERGE = "c".repeat(64);
const RUN_ID = 77;

function taskBody() {
  const task = { integration: { pullRequest: 2, checks: [{ name: "Regression tests", headSha: HEAD, conclusion: "success", runId: RUN_ID }] } };
  return "<!-- agent-task:v1 -->\n```json\n" + JSON.stringify(task) + "\n```\n<!-- /agent-task:v1 -->";
}

function commitRecord(sha, committedAt) {
  return {
    sha,
    commit: {
      message: "feat: correlated work",
      author: { date: committedAt, name: "Author", email: "author@example.test" },
      committer: { date: committedAt, name: "Committer", email: "committer@example.test" }
    },
    author: { login: "owner" },
    committer: { login: "owner" },
    parents: [{ sha: "a".repeat(64) }]
  };
}

test("repository GraphQL snapshot captures source-native author and timestamp fields", () => {
  assert.match(REPOSITORY_QUERY, /createdAt updatedAt author \{ login \}/);
  assert.match(REPOSITORY_QUERY, /mergeCommit \{ oid \}/);
});

test("tracked PR selection includes assistant-authored merged PRs", () => {
  const issues = [{ body: taskBody() }];
  const pullRequests = [
    { number: 2, state: "MERGED", body: "<!-- authored-by:assistant -->" },
    { number: 3, state: "OPEN", body: "human-authored" }
  ];
  assert.deepEqual([...trackedPullRequestNumbers(issues, pullRequests)], [2]);
});

test("captures PR commits, merge commit, author classification, timestamps, and linked workflow runs", async () => {
  const issue = {
    number: 1,
    title: "Task",
    state: "OPEN",
    body: taskBody(),
    createdAt: "2026-12-14T14:00:00Z",
    updatedAt: "2026-12-14T14:01:00Z",
    author: { login: "owner" }
  };
  const pr = {
    number: 2,
    title: "Implementation",
    state: "MERGED",
    body: "<!-- authored-by:assistant -->",
    createdAt: "2026-12-14T14:02:00Z",
    updatedAt: "2026-12-14T14:10:00Z",
    author: { login: "owner" },
    isDraft: false,
    headRefName: "feature/task",
    headRefOid: HEAD,
    headRepository: { nameWithOwner: "owner/repo" },
    baseRefName: "main",
    baseRefOid: "a".repeat(64),
    mergedAt: "2026-12-14T14:10:00Z",
    mergeCommit: { oid: MERGE },
    mergeable: "MERGEABLE",
    reviewDecision: "APPROVED"
  };
  const graphql = async query => {
    assert.match(query, /author \{ login \}/);
    return {
      repository: {
        defaultBranchRef: { name: "main", target: { oid: "a".repeat(64) } },
        issues: { nodes: [issue], pageInfo: { hasNextPage: false, endCursor: null } },
        pullRequests: { nodes: [pr], pageInfo: { hasNextPage: false, endCursor: null } }
      },
      rateLimit: { remaining: 4900, resetAt: "2026-12-14T15:00:00Z", cost: 1 }
    };
  };
  const commit = commitRecord(HEAD, "2026-12-14T14:05:00Z");
  const mergeCommit = commitRecord(MERGE, "2026-12-14T14:10:00Z");
  const run = {
    id: RUN_ID,
    name: "Regression tests",
    event: "pull_request",
    head_sha: HEAD,
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-14T14:06:00Z",
    updated_at: "2026-12-14T14:07:00Z",
    run_attempt: 1,
    workflow_id: 9,
    actor: { login: "owner" },
    triggering_actor: { login: "owner" },
    pull_requests: [{ number: 2 }]
  };
  const calls = [];
  const rest = {
    pulls: { listCommits: async args => { calls.push(["commits", args]); return { data: [commit] }; } },
    repos: { getCommit: async args => { calls.push(["merge", args]); return { data: mergeCommit }; } },
    actions: { getWorkflowRun: async args => { calls.push(["run", args]); return { data: run }; } }
  };
  const snapshot = await captureRepositorySnapshot({ graphql, rest, owner: "owner", repo: "repo" });
  assert.equal(snapshot.issues[0].createdAt, issue.createdAt);
  assert.equal(snapshot.issues[0].authorLogin, "owner");
  assert.equal(snapshot.pullRequests[0].createdAt, pr.createdAt);
  assert.equal(snapshot.pullRequests[0].authorLogin, "owner");
  assert.equal(snapshot.pullRequests[0].mergeCommitSha, MERGE);
  assert.equal(snapshot.pullRequests[0].commits[0].sha, HEAD);
  assert.equal(snapshot.pullRequests[0].commits[0].committedAt, "2026-12-14T14:05:00Z");
  assert.equal(snapshot.pullRequests[0].mergeCommit.sha, MERGE);
  assert.equal(snapshot.workflowRuns[0].id, RUN_ID);
  assert.equal(snapshot.workflowRuns[0].headSha, HEAD);
  assert.equal(snapshot.workflowRuns[0].pullRequests[0], 2);
  assert.deepEqual(calls.map(call => call[0]), ["commits", "merge", "run"]);
});

test("paginates PR commit inventories instead of silently truncating at 100", async () => {
  const calls = [];
  const rest = {
    pulls: {
      listCommits: async args => {
        calls.push(args.page);
        const records = Array.from({ length: args.page === 1 ? 100 : 1 }, (_, index) => {
          const number = (args.page - 1) * 100 + index;
          return commitRecord(number.toString(16).padStart(64, "0"), "2026-12-14T14:05:00Z");
        });
        return { data: records };
      }
    }
  };
  const commits = await listPullRequestCommits(rest, "owner", "repo", 2);
  assert.equal(commits.length, 101);
  assert.deepEqual(calls, [1, 2]);
});
