const test = require("node:test");
const assert = require("node:assert/strict");
const {
  REPOSITORY_QUERY,
  captureRepositorySnapshot,
  buildTaskGraphSnapshot,
  buildBranchLifecycleSnapshot
} = require("../scripts/github-task-snapshot");

const sha = letter => letter.repeat(64);
const fence = String.fromCharCode(96).repeat(3);
const taskBody = number => [
  "<!-- agent-task:v1 -->",
  fence + "json",
  JSON.stringify({ schemaVersion: 1, issue: 1, integration: { pullRequest: number } }),
  fence,
  "<!-- /agent-task:v1 -->"
].join("\n");

function connection(nodes, hasNextPage = false, endCursor = null) {
  return { nodes, pageInfo: { hasNextPage, endCursor } };
}

function issue(number, body = "", state = "OPEN") {
  return { number, title: "Issue " + number, state, body };
}

function pull(number, body = "", state = "OPEN") {
  return {
    number,
    title: "PR " + number,
    state,
    body,
    isDraft: false,
    headRefName: "feature/" + number,
    headRefOid: sha("b"),
    headRepository: { nameWithOwner: "Afthen/wallet-money-tracker" },
    baseRefName: "main",
    baseRefOid: sha("a"),
    mergedAt: state === "CLOSED" || state === "MERGED" ? "2026-12-13T00:00:00Z" : null,
    mergeable: "MERGEABLE",
    reviewDecision: null
  };
}

function repositoryPage(issues, pulls, issueHasNext, issueCursor, pullHasNext, pullCursor) {
  return {
    repository: {
      defaultBranchRef: { name: "main", target: { oid: sha("a") } },
      issues: connection(issues, issueHasNext, issueCursor),
      pullRequests: connection(pulls, pullHasNext, pullCursor)
    },
    rateLimit: { remaining: 4900, resetAt: "2026-12-13T09:00:00Z", cost: 12 }
  };
}

function detailPage({ filesHasNext = false, threadsHasNext = false } = {}) {
  return {
    repository: {
      pr0: {
        number: 205,
        files: connection([{ path: "index.html" }, { path: "js/app.js" }], filesHasNext, filesHasNext ? "files-next" : null),
        reviewThreads: connection([{ isResolved: true }, { isResolved: false }], threadsHasNext, threadsHasNext ? "threads-next" : null)
      }
    },
    rateLimit: { remaining: 4800, resetAt: "2026-12-13T09:00:00Z", cost: 8 }
  };
}

function fakeGraphql(responses) {
  const calls = [];
  const graphql = async (query, variables) => {
    calls.push({ query, variables });
    const response = responses.shift();
    if (!response) throw new Error("Unexpected GraphQL call.");
    return response;
  };
  return { graphql, calls };
}


test("paginates the pull-request connection independently", async () => {
  const fake = fakeGraphql([
    repositoryPage([issue(1, taskBody(205))], [pull(205)], false, "issues-end", true, "pulls-page-1"),
    repositoryPage([], [pull(201, "", "MERGED")], false, "issues-end", false, "pulls-page-2"),
    detailPage()
  ]);
  const snapshot = await captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" });
  assert.deepEqual(snapshot.pullRequests.map(item => item.number), [201, 205]);
  assert.equal(fake.calls.length, 3);
});

test("tracks task-bearing PR nodes even without an issue-level integration pointer", async () => {
  const fake = fakeGraphql([
    repositoryPage([issue(1)], [pull(205, taskBody(205))], false, "issues-end", false, "pulls-end"),
    detailPage()
  ]);
  const snapshot = await captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" });
  const mapped = buildTaskGraphSnapshot(snapshot);
  assert.deepEqual(snapshot.trackedPullRequestNumbers, [205]);
  assert.ok(mapped.issues.some(item => item.number === 205 && item.isPullRequest === true));
  assert.equal(snapshot.pullRequests[0].changedPathsComplete, true);
});

test("captures paginated issues and PRs with bounded detail for tracked open candidates", async () => {
  const first = repositoryPage(
    [issue(1, taskBody(205))],
    [pull(205)],
    true,
    "issues-page-1",
    false,
    "pulls-page-1"
  );
  const second = repositoryPage(
    [issue(2, "ordinary issue")],
    [],
    false,
    "issues-page-2",
    false,
    "pulls-page-1"
  );
  const fake = fakeGraphql([first, second, detailPage()]);
  const snapshot = await captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" });

  assert.equal(snapshot.defaultBranch, "main");
  assert.equal(snapshot.targetBranchSha, sha("a"));
  assert.deepEqual(snapshot.issues.map(item => item.number), [1, 2]);
  assert.deepEqual(snapshot.trackedPullRequestNumbers, [205]);
  assert.equal(snapshot.pullRequests.length, 1);
  assert.deepEqual(snapshot.pullRequests[0].changedPaths, ["index.html", "js/app.js"]);
  assert.equal(snapshot.pullRequests[0].changedPathsComplete, true);
  assert.equal(snapshot.pullRequests[0].unresolvedThreads, 1);
  assert.equal(snapshot.pullRequests[0].reviewDecision, "none");
  assert.equal(fake.calls.length, 3);
  assert.ok(fake.calls.every(call => call.query.includes("rateLimit")));
  assert.ok(fake.calls[0].query.includes("issues(first:100"));
  assert.ok(fake.calls[0].query.includes("pullRequests(first:100"));
  assert.ok(fake.calls[2].query.includes("pr0: pullRequest(number:205)"));
  assert.ok(snapshot.rateLimit.remaining <= 4800);
});

test("task graph mapping preserves closed PR merge evidence and tracked changed paths", async () => {
  const fake = fakeGraphql([
    repositoryPage(
      [issue(1, taskBody(205))],
      [pull(205), pull(201, "", "CLOSED")],
      false,
      "issues-end",
      false,
      "pulls-end"
    ),
    detailPage()
  ]);
  const captured = await captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" });
  const mapped = buildTaskGraphSnapshot(captured, sha("c"));
  const closed = mapped.pullRequests.find(item => item.number === 201);
  const open = mapped.pullRequests.find(item => item.number === 205);
  assert.equal(mapped.targetBranchSha, sha("c"));
  assert.equal(closed.state, "closed");
  assert.ok(closed.mergedAt);
  assert.equal(open.changedPathsComplete, true);
  assert.equal(open.headRef, "feature/205");
  assert.equal(open.baseRef, "main");
});

test("branch lifecycle mapping retains task metadata, real issue links, and superseder references", async () => {
  const prBody = "Closes #1 and #2\nSuperseded by #201";
  const fake = fakeGraphql([
    repositoryPage(
      [issue(1, taskBody(205)), issue(2)],
      [pull(205, prBody)],
      false,
      "issues-end",
      false,
      "pulls-end"
    ),
    detailPage()
  ]);
  const captured = await captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" });
  const mapped = buildBranchLifecycleSnapshot(captured, {
    branches: [{ name: "main", sha: sha("a") }, { name: "feature/205", sha: sha("b") }],
    comparisons: []
  });
  assert.deepEqual(mapped.validIssueNumbers, [1, 2]);
  assert.equal(mapped.issues.length, 1);
  assert.equal(mapped.issues[0].taskMetadata.integration.pullRequest, 205);
  assert.deepEqual(mapped.pullRequests[0].linkedIssueNumbers, [1, 2]);
  assert.deepEqual(mapped.pullRequests[0].supersededByPrNumbers, [201]);
  assert.equal(mapped.repositoryFullName, "Afthen/wallet-money-tracker");
});

test("fails closed when a tracked PR changed-file connection is incomplete", async () => {
  const fake = fakeGraphql([
    repositoryPage([issue(1, taskBody(205))], [pull(205)], false, "issues-end", false, "pulls-end"),
    detailPage({ filesHasNext: true })
  ]);
  await assert.rejects(
    captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" }),
    /Changed-file list exceeds the bounded GraphQL page/
  );
});

test("fails closed when a tracked PR review-thread connection is incomplete", async () => {
  const fake = fakeGraphql([
    repositoryPage([issue(1, taskBody(205))], [pull(205)], false, "issues-end", false, "pulls-end"),
    detailPage({ threadsHasNext: true })
  ]);
  await assert.rejects(
    captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" }),
    /Review-thread list exceeds the bounded GraphQL page/
  );
});

test("fails closed when pagination claims another page without a cursor", async () => {
  const fake = fakeGraphql([
    repositoryPage([issue(1)], [], true, null, false, null)
  ]);
  await assert.rejects(
    captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" }),
    /issue pagination omitted its end cursor/
  );
});

test("the shared snapshot query uses GraphQL connections and rate-limit telemetry", () => {
  assert.ok(REPOSITORY_QUERY.includes("issues(first:100"));
  assert.ok(REPOSITORY_QUERY.includes("pullRequests(first:100"));
  assert.ok(REPOSITORY_QUERY.includes("states:[OPEN,CLOSED,MERGED]"));
  assert.ok(REPOSITORY_QUERY.includes("rateLimit { remaining resetAt cost }"));
  assert.equal(REPOSITORY_QUERY.includes("github.rest"), false);
});
