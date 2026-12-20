"use strict";

const {
  evaluateBranchDeletion,
  cleanupMergedPullRequest
} = require("./branch-cleanup.js");

function selectMergedPullRequestCandidates({
  pullRequests,
  repositoryFullName,
  defaultBranch,
  maxBranches = 200
}) {
  if (!Number.isInteger(maxBranches) || maxBranches < 1 || maxBranches > 500) {
    throw new RangeError("maxBranches must be an integer from 1 through 500");
  }
  const newestByBranch = new Map();
  const ordered = [...(pullRequests || [])]
    .filter(pr => pr && pr.merged_at && pr.head && pr.head.repo &&
      pr.head.repo.full_name === repositoryFullName &&
      typeof pr.head.ref === "string" && pr.head.ref &&
      pr.head.ref !== defaultBranch)
    .sort((a, b) => String(b.merged_at).localeCompare(String(a.merged_at)) ||
      Number(b.number) - Number(a.number));
  for (const pr of ordered) {
    if (!newestByBranch.has(pr.head.ref)) newestByBranch.set(pr.head.ref, pr);
  }
  return [...newestByBranch.values()].slice(0, maxBranches);
}

async function previewMergedPullRequest({ github, owner, repo, pullRequest }) {
  const repositoryFullName = owner + "/" + repo;
  const { data: repository } = await github.rest.repos.get({ owner, repo });
  const head = pullRequest.head || {};
  if (!head.repo || head.repo.full_name !== repositoryFullName) {
    return { status: "skipped", reason: "head-is-not-same-repository" };
  }
  if (!head.ref || head.ref === repository.default_branch) {
    return { status: "skipped", reason: "default-or-missing-branch" };
  }
  let branch;
  try {
    ({ data: branch } = await github.rest.repos.getBranch({ owner, repo, branch: head.ref }));
  } catch (error) {
    if (error && error.status === 404) return { status: "skipped", reason: "branch-no-longer-exists" };
    throw error;
  }
  const { data: openPullRequests } = await github.rest.pulls.list({
    owner, repo, state: "open", head: owner + ":" + head.ref, per_page: 100
  });
  return evaluateBranchDeletion({
    pullRequest: { ...pullRequest, merged: true },
    repositoryFullName,
    defaultBranch: repository.default_branch,
    currentBranchSha: branch.commit && branch.commit.sha,
    branchProtected: branch.protected,
    otherOpenPullRequests: openPullRequests
  });
}

async function runBatchCleanup({
  github,
  owner,
  repo,
  maxBranches = 200,
  dryRun = false
}) {
  const repositoryFullName = owner + "/" + repo;
  const { data: repository } = await github.rest.repos.get({ owner, repo });
  const pullRequests = await github.paginate(github.rest.pulls.list, {
    owner, repo, state: "closed", sort: "updated", direction: "desc", per_page: 100
  });
  const candidates = selectMergedPullRequestCandidates({
    pullRequests,
    repositoryFullName,
    defaultBranch: repository.default_branch,
    maxBranches
  });
  const results = [];
  for (const pullRequest of candidates) {
    if (dryRun) {
      const decision = await previewMergedPullRequest({ github, owner, repo, pullRequest });
      results.push({
        ...decision,
        pullRequest: pullRequest.number,
        branch: pullRequest.head.ref,
        sha: pullRequest.head.sha
      });
    } else {
      results.push(await cleanupMergedPullRequest({
        github,
        owner,
        repo,
        pullRequestNumber: pullRequest.number
      }));
    }
  }
  const counts = results.reduce((summary, item) => {
    summary[item.status] = (summary[item.status] || 0) + 1;
    return summary;
  }, {});
  return {
    repository: repositoryFullName,
    defaultBranch: repository.default_branch,
    scannedMergedPullRequests: pullRequests.filter(pr => !!pr.merged_at).length,
    uniqueCandidateBranches: candidates.length,
    dryRun,
    counts,
    results
  };
}

module.exports = { selectMergedPullRequestCandidates, previewMergedPullRequest, runBatchCleanup };
