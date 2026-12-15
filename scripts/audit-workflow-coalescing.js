"use strict";

const { isHexSha } = require("./structured-text");

const REQUIRED_CI_WORKFLOWS = Object.freeze([
  "Regression tests",
  "Deterministic UI quality"
]);

function compareRunOrder(a, b) {
  return (Number(a.run_number) - Number(b.run_number)) ||
    (Number(a.run_attempt || 1) - Number(b.run_attempt || 1));
}

function selectLatestRun(runs, name, headSha) {
  return runs
    .filter(run => run && run.name === name && run.event === "pull_request" && run.head_sha === headSha)
    .sort(compareRunOrder)
    .at(-1) || null;
}

function selectPostCiAudit({ sourceRun, pullRequest, workflowRuns, alreadyCompleted = false }) {
  if (alreadyCompleted) return { shouldRun: false, reason: "audit-already-completed-for-this-pr-head" };
  if (!sourceRun || sourceRun.event !== "pull_request") {
    return { shouldRun: false, reason: "source-is-not-a-pull-request-run" };
  }
  const pullRequestNumber = sourceRun.pull_requests?.[0]?.number;
  if (!Number.isSafeInteger(pullRequestNumber) || pullRequestNumber < 1) {
    return { shouldRun: false, reason: "source-has-no-associated-pull-request" };
  }
  if (!pullRequest || pullRequest.number !== pullRequestNumber || pullRequest.state !== "open") {
    return { shouldRun: false, reason: "pull-request-is-not-open-or-does-not-match" };
  }
  if (!isHexSha(sourceRun.head_sha || "") || pullRequest.head?.sha !== sourceRun.head_sha) {
    return { shouldRun: false, reason: "source-head-is-stale" };
  }
  const latestRuns = REQUIRED_CI_WORKFLOWS.map(name => selectLatestRun(workflowRuns || [], name, sourceRun.head_sha));
  if (latestRuns.some(run => !run)) {
    return { shouldRun: false, reason: "both-required-ci-runs-are-not-present" };
  }
  if (latestRuns.some(run => run.status !== "completed" || run.conclusion !== "success")) {
    return { shouldRun: false, reason: "latest-required-ci-run-did-not-succeed" };
  }
  const latestSource = latestRuns.find(run => run.name === sourceRun.name);
  if (!latestSource || latestSource.id !== sourceRun.id ||
      Number(latestSource.run_attempt || 1) !== Number(sourceRun.run_attempt || 1)) {
    return { shouldRun: false, reason: "source-is-not-the-latest-attempt-for-its-workflow" };
  }
  return { shouldRun: true, reason: "latest-open-pr-head-has-both-successful-ci-runs" };
}

module.exports = { REQUIRED_CI_WORKFLOWS, selectPostCiAudit };
