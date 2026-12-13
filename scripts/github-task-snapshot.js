"use strict";

const TASK_MARKER = "<!-- agent-task:v1 -->";
const TASK_END = "<!-- /agent-task:v1 -->";
const FENCE = String.fromCharCode(96).repeat(3);

const REPOSITORY_QUERY = [
  "query($owner:String!,$repo:String!,$issueCursor:String,$pullCursor:String) {",
  "  repository(owner:$owner,name:$repo) {",
  "    defaultBranchRef { name target { oid } }",
  "    issues(first:100,after:$issueCursor,states:[OPEN,CLOSED,MERGED]) {",
  "      nodes { number title state body }",
  "      pageInfo { hasNextPage endCursor }",
  "    }",
  "    pullRequests(first:100,after:$pullCursor,states:[OPEN,CLOSED,MERGED]) {",
  "      nodes { number title state body isDraft headRefName headRefOid headRepository { nameWithOwner } baseRefName baseRefOid mergedAt mergeable reviewDecision }",
  "      pageInfo { hasNextPage endCursor }",
  "    }",
  "  }",
  "  rateLimit { remaining resetAt cost }",
  "}"
].join("\n");

function parseTaskMetadata(body) {
  const text = typeof body === "string" ? body : "";
  const start = text.indexOf(TASK_MARKER);
  const end = text.indexOf(TASK_END, start + 1);
  if (start < 0 && end < 0) return { found: false };
  if (start < 0 || end < 0) return { found: true, error: true };
  const block = text.slice(start, end);
  const jsonStart = block.indexOf(FENCE + "json");
  const payloadStart = jsonStart >= 0 ? block.indexOf("\n", jsonStart) : -1;
  const payloadEnd = payloadStart >= 0 ? block.indexOf(FENCE, payloadStart + 1) : -1;
  if (payloadStart < 0 || payloadEnd < 0) return { found: true, error: true };
  try {
    return { found: true, metadata: JSON.parse(block.slice(payloadStart + 1, payloadEnd).trim()) };
  } catch {
    return { found: true, error: true };
  }
}

function normalizeState(state) {
  const normalized = String(state || "").toLowerCase();
  return normalized === "merged" ? "closed" : normalized;
}

function normalizeReviewDecision(decision) {
  if (decision === "APPROVED") return "approved";
  if (decision === "CHANGES_REQUESTED") return "changes_requested";
  if (decision === "REVIEW_REQUIRED") return "review_required";
  return "none";
}

function trackedPullRequestNumbers(issues, pullRequests) {
  const numbers = new Set();
  for (const issue of issues) {
    const parsed = parseTaskMetadata(issue.body);
    const number = parsed.metadata && parsed.metadata.integration && parsed.metadata.integration.pullRequest;
    if (Number.isInteger(number) && number > 0) numbers.add(number);
  }
  for (const pr of pullRequests) {
    if (typeof pr.body === "string" && pr.body.includes(TASK_MARKER) && pr.state === "OPEN") numbers.add(pr.number);
  }
  return numbers;
}

function buildDetailsQuery(numbers) {
  const fields = numbers.map((number, index) => [
    "    pr" + index + ": pullRequest(number:" + number + ") {",
    "      number",
    "      files(first:100) { nodes { path } pageInfo { hasNextPage endCursor } }",
    "      reviewThreads(first:100) { nodes { isResolved } pageInfo { hasNextPage endCursor } }",
    "    }"
  ].join("\n")).join("\n");
  return [
    "query($owner:String!,$repo:String!) {",
    "  repository(owner:$owner,name:$repo) {",
    fields,
    "  }",
    "  rateLimit { remaining resetAt cost }",
    "}"
  ].join("\n");
}

function summarizeRateLimits(entries) {
  const valid = entries.filter(item => item && Number.isFinite(item.remaining));
  if (!valid.length) return { remaining: null, resetAt: null, totalCost: null };
  return {
    remaining: Math.min(...valid.map(item => item.remaining)),
    resetAt: valid[valid.length - 1].resetAt || null,
    totalCost: valid.reduce((sum, item) => sum + (Number(item.cost) || 0), 0)
  };
}

async function captureRepositorySnapshot({ graphql, owner, repo }) {
  if (typeof graphql !== "function") throw new TypeError("A GraphQL client is required.");
  if (!owner || !repo) throw new TypeError("Repository owner and name are required.");

  const issues = [];
  const pullRequests = [];
  const rateLimits = [];
  let issueCursor = null;
  let pullCursor = null;
  let issuesDone = false;
  let pullsDone = false;
  let defaultBranch = null;
  let targetBranchSha = null;
  let pageCount = 0;

  while (!issuesDone || !pullsDone) {
    pageCount += 1;
    if (pageCount > 100) throw new Error("Repository issue/PR snapshot exceeded 100 GraphQL pages.");
    const data = await graphql(REPOSITORY_QUERY, { owner, repo, issueCursor, pullCursor });
    const repository = data && data.repository;
    if (!repository) throw new Error("GraphQL repository snapshot was incomplete.");
    if (!defaultBranch) {
      const ref = repository.defaultBranchRef;
      if (!ref || !ref.name || !ref.target || !ref.target.oid) throw new Error("GraphQL default-branch ref was incomplete.");
      defaultBranch = ref.name;
      targetBranchSha = ref.target.oid;
    }

    if (!issuesDone) {
      const connection = repository.issues;
      if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) throw new Error("GraphQL issue connection was incomplete.");
      issues.push(...connection.nodes);
      if (connection.pageInfo.hasNextPage) {
        if (!connection.pageInfo.endCursor) throw new Error("GraphQL issue pagination omitted its end cursor.");
        issueCursor = connection.pageInfo.endCursor;
      } else {
        issuesDone = true;
        issueCursor = connection.pageInfo.endCursor || issueCursor;
      }
    }

    if (!pullsDone) {
      const connection = repository.pullRequests;
      if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) throw new Error("GraphQL pull-request connection was incomplete.");
      pullRequests.push(...connection.nodes);
      if (connection.pageInfo.hasNextPage) {
        if (!connection.pageInfo.endCursor) throw new Error("GraphQL pull-request pagination omitted its end cursor.");
        pullCursor = connection.pageInfo.endCursor;
      } else {
        pullsDone = true;
        pullCursor = connection.pageInfo.endCursor || pullCursor;
      }
    }

    if (data.rateLimit) rateLimits.push(data.rateLimit);
  }

  const tracked = trackedPullRequestNumbers(issues, pullRequests);
  const openTracked = pullRequests.filter(pr => pr.state === "OPEN" && tracked.has(pr.number));
  const detailsByNumber = new Map();

  if (openTracked.length) {
    const detailData = await graphql(buildDetailsQuery(openTracked.map(pr => pr.number)), { owner, repo });
    const detailRepository = detailData && detailData.repository;
    if (!detailRepository) throw new Error("GraphQL tracked pull-request details were incomplete.");
    if (detailData.rateLimit) rateLimits.push(detailData.rateLimit);

    openTracked.forEach((pr, index) => {
      const detail = detailRepository["pr" + index];
      if (!detail || detail.number !== pr.number) throw new Error("GraphQL details missing for tracked open PR #" + pr.number + ".");
      if (!detail.files || !Array.isArray(detail.files.nodes) || !detail.files.pageInfo) throw new Error("Changed-file list incomplete for PR #" + pr.number + ".");
      if (detail.files.pageInfo.hasNextPage) throw new Error("Changed-file list exceeds the bounded GraphQL page for PR #" + pr.number + "; refusing an incomplete snapshot.");
      if (!detail.reviewThreads || !Array.isArray(detail.reviewThreads.nodes) || !detail.reviewThreads.pageInfo) throw new Error("Review-thread list incomplete for PR #" + pr.number + ".");
      if (detail.reviewThreads.pageInfo.hasNextPage) throw new Error("Review-thread list exceeds the bounded GraphQL page for PR #" + pr.number + "; refusing an incomplete snapshot.");
      detailsByNumber.set(pr.number, {
        changedPaths: detail.files.nodes.map(file => file.path),
        unresolvedThreads: detail.reviewThreads.nodes.filter(thread => thread.isResolved !== true).length
      });
    });
  }

  const normalizedIssues = issues.map(issue => ({
    number: issue.number,
    title: issue.title,
    state: normalizeState(issue.state),
    body: issue.body || ""
  })).sort((a, b) => a.number - b.number);

  const normalizedPullRequests = pullRequests.map(pr => {
    const details = detailsByNumber.get(pr.number);
    return {
      number: pr.number,
      title: pr.title,
      state: normalizeState(pr.state),
      body: pr.body || "",
      draft: pr.isDraft === true,
      mergeable: pr.mergeable === "MERGEABLE",
      headRef: pr.headRefName,
      headSha: pr.headRefOid,
      headRepo: pr.headRepository && pr.headRepository.nameWithOwner ? pr.headRepository.nameWithOwner : null,
      baseRef: pr.baseRefName,
      baseSha: pr.baseRefOid,
      mergedAt: pr.mergedAt || null,
      reviewDecision: normalizeReviewDecision(pr.reviewDecision),
      changedPaths: details ? details.changedPaths : [],
      changedPathsComplete: Boolean(details),
      unresolvedThreads: details ? details.unresolvedThreads : null
    };
  }).sort((a, b) => a.number - b.number);

  return {
    repositoryFullName: owner + "/" + repo,
    defaultBranch,
    targetBranchSha,
    issues: normalizedIssues,
    pullRequests: normalizedPullRequests,
    rateLimit: summarizeRateLimits(rateLimits),
    trackedPullRequestNumbers: [...tracked].sort((a, b) => a - b)
  };
}

function buildTaskGraphSnapshot(snapshot, targetBranchSha) {
  const issueNodes = snapshot.issues.map(issue => ({
    number: issue.number,
    title: issue.title,
    state: issue.state,
    body: issue.body
  }));
  const taskPullRequestNodes = snapshot.pullRequests
    .filter(pr => pr.body.includes(TASK_MARKER))
    .map(pr => ({
      number: pr.number,
      title: pr.title,
      state: pr.state,
      body: pr.body,
      isPullRequest: true
    }));
  const pullRequestNodes = snapshot.pullRequests.map(pr => ({
    number: pr.number,
    state: pr.state,
    draft: pr.draft,
    mergeable: pr.mergeable,
    headRef: pr.headRef,
    headSha: pr.headSha,
    baseRef: pr.baseRef,
    baseSha: pr.baseSha,
    mergedAt: pr.mergedAt,
    changedPaths: pr.changedPaths,
    changedPathsComplete: pr.changedPathsComplete,
    reviewDecision: pr.reviewDecision,
    unresolvedThreads: pr.unresolvedThreads
  })).sort((a, b) => a.number - b.number);
  return {
    issues: [...issueNodes, ...taskPullRequestNodes].sort((a, b) => a.number - b.number),
    pullRequests: pullRequestNodes,
    targetBranchSha: targetBranchSha || snapshot.targetBranchSha
  };
}

function buildBranchLifecycleSnapshot(snapshot, { branches, comparisons }) {
  const validIssueNumbers = new Set(snapshot.issues.map(issue => issue.number).sort((a, b) => a - b));
  const taskIssues = snapshot.issues.flatMap(issue => {
    const parsed = parseTaskMetadata(issue.body);
    if (!parsed.found) return [];
    if (parsed.error) return [{ number: issue.number, state: issue.state, title: issue.title, taskMetadataError: true }];
    return [{ number: issue.number, state: issue.state, title: issue.title, taskMetadata: parsed.metadata }];
  });
  const pullRequests = snapshot.pullRequests.map(pr => {
    const body = pr.body || "";
    const supersededLines = body.split("\n").filter(line => /superseded by/i.test(line)).join(" ");
    const supersededByPrNumbers = [...supersededLines.matchAll(/#([0-9]+)/g)].map(match => Number(match[1]));
    const linkedIssueNumbers = [...body.matchAll(/#([0-9]+)/g)]
      .map(match => Number(match[1]))
      .filter(number => validIssueNumbers.has(number));
    return {
      number: pr.number,
      state: pr.state,
      mergedAt: pr.mergedAt,
      headRef: pr.headRef,
      headSha: pr.headSha,
      headRepo: pr.headRepo,
      linkedIssueNumbers: [...new Set(linkedIssueNumbers)],
      supersededByPrNumbers: [...new Set(supersededByPrNumbers)].sort((a, b) => a - b)
    };
  }).sort((a, b) => a.number - b.number);
  return {
    repositoryFullName: snapshot.repositoryFullName,
    defaultBranch: snapshot.defaultBranch,
    branches: [...branches].sort((a, b) => a.name.localeCompare(b.name)),
    pullRequests,
    validIssueNumbers: [...validIssueNumbers],
    issues: taskIssues.sort((a, b) => a.number - b.number),
    comparisons: [...comparisons].sort((a, b) => a.branch.localeCompare(b.branch))
  };
}

module.exports = {
  REPOSITORY_QUERY,
  buildDetailsQuery,
  parseTaskMetadata,
  trackedPullRequestNumbers,
  captureRepositorySnapshot,
  buildTaskGraphSnapshot,
  buildBranchLifecycleSnapshot
};
