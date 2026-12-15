"use strict";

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

function selectPostCiAudit({ sourceRun, pullRequest, workflowRuns }) {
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
  if (!/^[0-9a-f]{40}$/.test(sourceRun.head_sha || "") || pullRequest.head?.sha !== sourceRun.head_sha) {
    return { shouldRun: false, reason: "source-head-is-stale" };
  }
  const latestRuns = REQUIRED_CI_WORKFLOWS.map(name => selectLatestRun(workflowRuns || [], name, sourceRun.head_sha));
  if (latestRuns.some(run => !run)) {
    return { shouldRun: false, reason: "both-required-ci-runs-are-not-present" };
  }
  if (latestRuns.some(run => run.status !== "completed" || run.conclusion !== "success")) {
    return { shouldRun: false, reason: "latest-required-ci-run-did-not-succeed" };
  }
  const winner = [...latestRuns].sort((a, b) =>
    String(a.updated_at).localeCompare(String(b.updated_at)) ||
    String(a.name).localeCompare(String(b.name))
  ).at(-1);
  if (winner.id !== sourceRun.id || Number(winner.run_attempt || 1) !== Number(sourceRun.run_attempt || 1)) {
    return {
      shouldRun: false,
      reason: "another-required-ci-completion-is-the-coalesced-trigger",
      winner: { id: winner.id, name: winner.name, runAttempt: winner.run_attempt || 1 }
    };
  }
  return {
    shouldRun: true,
    reason: "latest-open-pr-head-has-both-successful-ci-runs",
    winner: { id: winner.id, name: winner.name, runAttempt: winner.run_attempt || 1 }
  };
}

module.exports = { REQUIRED_CI_WORKFLOWS, selectPostCiAudit };
