"use strict";

function skipped(reason) {
  return { status: "skipped", reason };
}

function evaluateBranchDeletion({
  pullRequest,
  repositoryFullName,
  defaultBranch,
  currentBranchSha,
  branchProtected,
  otherOpenPullRequests
}) {
  if (!pullRequest || pullRequest.merged !== true) return skipped("pull-request-not-merged");
  const head = pullRequest.head || {};
  if (!head.repo || head.repo.full_name !== repositoryFullName) return skipped("head-is-not-same-repository");
  if (!head.ref || head.ref === defaultBranch) return skipped("default-or-missing-branch");
  if (branchProtected !== false) return skipped("branch-protection-not-confirmed-absent");
  if (!head.sha || currentBranchSha !== head.sha) return skipped("head-sha-changed");
  const reused = (otherOpenPullRequests || []).some(pr =>
    pr.number !== pullRequest.number &&
    pr.state === "open" &&
    pr.head &&
    pr.head.repo &&
    pr.head.repo.full_name === repositoryFullName &&
    pr.head.ref === head.ref
  );
  if (reused) return skipped("another-open-pull-request-uses-branch");
  return { status: "eligible", ref: "heads/" + head.ref, sha: head.sha };
}

async function cleanupMergedPullRequest({ github, owner, repo, pullRequestNumber }) {
  const repositoryFullName = owner + "/" + repo;
  const { data: pullRequest } = await github.rest.pulls.get({
    owner, repo, pull_number: pullRequestNumber
  });
  if (pullRequest.merged !== true) return skipped("pull-request-not-merged");

  const { data: repository } = await github.rest.repos.get({ owner, repo });
  const head = pullRequest.head || {};
  if (!head.repo || head.repo.full_name !== repositoryFullName) return skipped("head-is-not-same-repository");
  if (!head.ref || head.ref === repository.default_branch) return skipped("default-or-missing-branch");

  let branch;
  try {
    ({ data: branch } = await github.rest.repos.getBranch({ owner, repo, branch: head.ref }));
  } catch (error) {
    if (error && error.status === 404) return skipped("branch-no-longer-exists");
    throw error;
  }

  let branchProtected;
  try {
    await github.rest.repos.getBranchProtection({ owner, repo, branch: head.ref });
    branchProtected = true;
  } catch (error) {
    if (error && error.status === 404) branchProtected = false;
    else return skipped("branch-protection-status-unavailable");
  }

  const listOpen = () => github.rest.pulls.list({
    owner, repo, state: "open", head: repositoryFullName + ":" + head.ref, per_page: 100
  });
  const { data: openPullRequests } = await listOpen();
  const decision = evaluateBranchDeletion({
    pullRequest,
    repositoryFullName,
    defaultBranch: repository.default_branch,
    currentBranchSha: branch.commit && branch.commit.sha,
    branchProtected,
    otherOpenPullRequests: openPullRequests
  });
  if (decision.status !== "eligible") return decision;

  // Re-read both the branch tip and open PR references immediately before deletion.
  let latestBranch;
  try {
    ({ data: latestBranch } = await github.rest.repos.getBranch({ owner, repo, branch: head.ref }));
  } catch (error) {
    if (error && error.status === 404) return skipped("branch-no-longer-exists");
    throw error;
  }
  if (!latestBranch.commit || latestBranch.commit.sha !== head.sha) return skipped("head-sha-changed-before-delete");

  const { data: latestOpenPullRequests } = await listOpen();
  const latestDecision = evaluateBranchDeletion({
    pullRequest,
    repositoryFullName,
    defaultBranch: repository.default_branch,
    currentBranchSha: latestBranch.commit.sha,
    branchProtected,
    otherOpenPullRequests: latestOpenPullRequests
  });
  if (latestDecision.status !== "eligible") return latestDecision;

  await github.rest.git.deleteRef({ owner, repo, ref: decision.ref });
  return { status: "deleted", ref: decision.ref, sha: decision.sha, pullRequest: pullRequest.number };
}

module.exports = { evaluateBranchDeletion, cleanupMergedPullRequest };
