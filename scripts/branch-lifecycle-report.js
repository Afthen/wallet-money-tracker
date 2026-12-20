"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const SYSTEM_STATE_REFS = new Set(["agent-leases", "agent-reservations"]);
function compareLocalRefs({ baseRef, headRef, cwd = process.cwd() }) {
  const run = args => execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024
  });
  try {
    run(["merge-base", baseRef, headRef]).trim();
    const aheadBy = Number(run(["rev-list", "--count", `${baseRef}..${headRef}`]).trim());
    const behindBy = Number(run(["rev-list", "--count", `${headRef}..${baseRef}`]).trim());
    const changedFiles = run(["diff", "--name-only", "-z", `${baseRef}...${headRef}`])
      .split(String.fromCharCode(0))
      .filter(Boolean);
    const status = aheadBy === 0 && behindBy === 0
      ? "identical"
      : aheadBy > 0 && behindBy === 0
        ? "ahead"
        : aheadBy === 0 && behindBy > 0
          ? "behind"
          : "diverged";
    return {
      status,
      aheadBy,
      behindBy,
      changedPathCount: changedFiles.length,
      sensitivePathWarning: changedFiles.some(file => { const normalized = file.toLowerCase(); return normalized.includes("plaintext") || (normalized.includes("historical") && normalized.includes("export")); })
    };
  } catch {
    return { status: "comparison-error", aheadBy: null, behindBy: null, changedPathCount: null, sensitivePathWarning: false };
  }
}
function supersededByMergedPr(pr, prsByNumber) {
  const ids = Array.isArray(pr.supersededByPrNumbers) ? pr.supersededByPrNumbers : [];
  return ids.filter(number => { const candidate = prsByNumber.get(number); return !!candidate && !!candidate.mergedAt; });
}
function issueNumberFromBranchName(branchName) {
  if (typeof branchName !== "string") return null;
  const [namespace, leaf] = branchName.split("/");
  const issueNamespaces = new Set(["feat", "feature", "fix", "chore", "docs", "governance", "test", "ui-baseline-candidate"]);
  if (issueNamespaces.has(namespace)) {
    let digits = "";
    for (const character of leaf || "") {
      if (character < "0" || character > "9") break;
      digits += character;
    }
    return digits ? Number(digits) : null;
  }
  if (namespace === "agent-workspace") {
    const parts = (leaf || "").split("-");
    const candidate = parts[parts.length - 1];
    if (candidate && [...candidate].every(character => character >= "0" && character <= "9")) {
      return Number(candidate);
    }
  }
  return null;
}

function buildBranchLifecycleReport(snapshot) {
  const errors = [];
  if (!snapshot || typeof snapshot !== "object") return { errors: ["snapshot must be an object"] };
  const defaultBranch = snapshot.defaultBranch;
  const branches = Array.isArray(snapshot.branches) ? snapshot.branches : [];
  const prs = Array.isArray(snapshot.pullRequests) ? snapshot.pullRequests : [];
  const issues = Array.isArray(snapshot.issues) ? snapshot.issues : [];
  const validIssueNumbers = new Set((Array.isArray(snapshot.validIssueNumbers) ? snapshot.validIssueNumbers : []).filter(Number.isInteger));
  const comparisons = Array.isArray(snapshot.comparisons) ? snapshot.comparisons : [];
  if (typeof snapshot.repositoryFullName !== "string" || !snapshot.repositoryFullName) errors.push("repositoryFullName must be a non-empty string");
  if (typeof defaultBranch !== "string" || !defaultBranch) errors.push("defaultBranch must be a non-empty string");
  if (!branches.some(branch => branch.name === defaultBranch)) errors.push("default branch is missing from branch snapshot");
  const branchNames = new Set();
  for (const item of branches) { if (!item || typeof item.name !== "string" || !item.name || typeof item.sha !== "string" || !item.sha) errors.push("every branch requires a name and SHA"); else if (branchNames.has(item.name)) errors.push("duplicate branch name: " + item.name); else branchNames.add(item.name); }
  const prsByNumber = new Map(), prsByHead = new Map();
  for (const pr of prs) {
    if (!pr || !Number.isInteger(pr.number) || typeof pr.headRef !== "string" || typeof pr.headSha !== "string") { errors.push("every PR requires a number, headRef, and headSha"); continue; }
    prsByNumber.set(pr.number, pr);
    if (pr.headRepo && snapshot.repositoryFullName && pr.headRepo !== snapshot.repositoryFullName) continue;
    if (!prsByHead.has(pr.headRef)) prsByHead.set(pr.headRef, []);
    prsByHead.get(pr.headRef).push(pr);
  }
  const ownersByBranch = new Map();
  const historicalIssuesByBranch = new Map();
  const issueNumbersSeen = new Set();
  for (const issue of issues) {
    if (!issue || !Number.isInteger(issue.number) || issueNumbersSeen.has(issue.number)) { errors.push("task issue snapshot contains an invalid or duplicate issue number"); continue; }
    issueNumbersSeen.add(issue.number);
    if (issue.state !== "closed" && issue.taskMetadataError) { errors.push("issue #" + issue.number + ": task metadata could not be parsed"); continue; }
    if (issue.state === "closed" && issue.taskMetadataError) continue;
    const metadata = issue && issue.taskMetadata;
    const branchName = metadata && metadata.checkpoint && metadata.checkpoint.branch;
    if (metadata && (typeof branchName !== "string" || !branchName)) {
      if (issue.state !== "closed") errors.push("issue #" + issue.number + ": task metadata has no checkpoint branch");
      continue;
    }
    if (typeof branchName !== "string" || !branchName) continue;
    if (branchName === "plan-only") {
      const hasWriteSet = Array.isArray(metadata.writeSet) && metadata.writeSet.length > 0;
      const hasSharedResources = Array.isArray(metadata.sharedResources) && metadata.sharedResources.length > 0;
      if (issue.state !== "closed" && (metadata.readiness !== "queued" || hasWriteSet || hasSharedResources || metadata.integration)) {
        errors.push("issue #" + issue.number + ": plan-only checkpoint is only valid for queued tasks with no write set, shared resources, or integration record");
      }
      continue;
    }
    if (branchName === defaultBranch) {
      if (issue.state !== "closed" && ["active", "ready"].includes(metadata.readiness)) {
        errors.push("issue #" + issue.number + ": active or ready task cannot own the default branch");
      }
      continue;
    }
    if (issue.state === "closed") {
      if (!historicalIssuesByBranch.has(branchName)) historicalIssuesByBranch.set(branchName, []);
      historicalIssuesByBranch.get(branchName).push(issue.number);
    } else if (["active", "ready", "blocked"].includes(metadata.readiness)) {
      if (!ownersByBranch.has(branchName)) ownersByBranch.set(branchName, []);
      ownersByBranch.get(branchName).push(issue.number);
    }
  }
  for (const [branchName, owners] of ownersByBranch) if (owners.length > 1) errors.push("multiple task issues own branch " + branchName + ": " + owners.map(x => "#" + x).join(", "));
  const comparisonByBranch = new Map(comparisons.filter(item => item && typeof item.branch === "string").map(item => [item.branch, item]));
  const report = [];
  for (const branch of branches) {
    if (branch.name === defaultBranch) continue;
    const related = prsByHead.get(branch.name) || [];
    const exact = related.filter(pr => pr.headSha === branch.sha);
    const owners = ownersByBranch.get(branch.name) || [];
    const historicalIssues = historicalIssuesByBranch.get(branch.name) || [];
    const linkedIssues = related.flatMap(pr => Array.isArray(pr.linkedIssueNumbers) ? pr.linkedIssueNumbers : []).filter(number => validIssueNumbers.has(number));
    const branchIssueNumber = issueNumberFromBranchName(branch.name);
    const branchIssue = validIssueNumbers.has(branchIssueNumber) ? issues.find(issue => issue.number === branchIssueNumber) : null;
    const branchIssueNumbers = branchIssue ? [branchIssueNumber] : [];
    const activeBranchIssueNumbers = branchIssue && branchIssue.state !== "closed" ? branchIssueNumbers : [];
    const issueNumbers = [...new Set([...owners, ...historicalIssues, ...linkedIssues, ...branchIssueNumbers])].sort((a,b) => a-b);
    const traceabilityGap = issueNumbers.length === 0;
    const activeIssueLinks = [...new Set([...owners, ...linkedIssues, ...activeBranchIssueNumbers])];
    if (SYSTEM_STATE_REFS.has(branch.name)) {
      if (related.length || owners.length || historicalIssues.length || linkedIssues.length) {
        errors.push("system state ref " + branch.name + " must not be associated with a task issue or PR");
      }
      report.push({
        name: branch.name,
        sha: branch.sha,
        status: "system-state-ref",
        safeForOwnerCleanup: false,
        reason: "Dedicated state-only registry ref; not a development branch and excluded from cleanup and traceability-gap classification.",
        issueNumbers: [],
        traceabilityGap: false,
        prNumbers: [],
        aheadBy: null,
        behindBy: null,
        changedPathCount: null,
        sensitivePathWarning: false
      });
      continue;
    }
    let status = "unclassified", safeForOwnerCleanup = false, reason = "";
    if (exact.some(pr => pr.state === "open")) { status = "active-pr"; reason = "branch tip exactly matches an open PR head"; if (activeIssueLinks.length === 0) errors.push("active PR branch " + branch.name + " has no reference to a real issue"); }
    else if (exact.some(pr => !!pr.mergedAt)) { status = "merged-pr"; safeForOwnerCleanup = true; reason = "branch tip exactly matches a merged PR head; no post-PR commits"; }
    else if (exact.some(pr => pr.state === "closed" && !pr.mergedAt)) {
      const superseders = exact.flatMap(pr => supersededByMergedPr(pr, prsByNumber));
      if (superseders.length) { status = "superseded-closed-pr"; safeForOwnerCleanup = true; reason = "closed PR branch is explicitly superseded by merged PR(s) #" + [...new Set(superseders)].join(", #"); }
      else { status = "closed-unmerged-no-superseder"; reason = "closed PR has no verified merged superseder; review remaining work for material value before cleanup; no default retention"; }
    } else if (related.length) {
      const superseders = related.flatMap(pr => supersededByMergedPr(pr, prsByNumber));
      if (superseders.length) {
        status = "superseded-post-pr-commit";
        safeForOwnerCleanup = true;
        reason = "post-PR branch commits are explicitly superseded by merged PR(s) #" + [...new Set(superseders)].join(", #");
      } else {
        status = "branch-tip-after-pr-head";
        reason = "branch tip differs from its associated PR head; post-PR commits require review";
      }
    }
    else if (owners.length) { status = "task-owned-no-pr"; reason = "open task metadata owns this branch, but no PR head is associated"; }
    else if (historicalIssues.length) {
      const historicalComparison = comparisonByBranch.get(branch.name);
      if (!historicalComparison || historicalComparison.status === "comparison-error" || !Number.isInteger(historicalComparison.aheadBy)) {
        status = "historical-no-pr-comparison-unavailable";
        reason = "closed task records historical ownership; no active owner or PR head is associated, and comparison evidence is unavailable. This is not a branch-retention mandate";
      } else if (historicalComparison.aheadBy === 0) {
        status = "historical-contained-in-main";
        safeForOwnerCleanup = !historicalComparison.sensitivePathWarning;
        reason = historicalComparison.sensitivePathWarning
          ? "closed task branch has no commits ahead of main; sensitive-path warning blocks cleanup classification, not because the implementation must be preserved"
          : "closed task branch has no commits ahead of main and no active owner or PR; no product-line retention is needed";
      } else {
        status = "historical-unique-commits";
        const sensitiveWarning = historicalComparison.sensitivePathWarning ? "; sensitive-path warning blocks cleanup classification" : "";
        reason = "closed task records historical ownership; " + historicalComparison.aheadBy + " commits are not in main and require material-value review; discard if they do not improve the current product" + sensitiveWarning;
      }
    }
    else {
      const comparison = comparisonByBranch.get(branch.name);
      if (!comparison) { status = "untracked-no-comparison"; reason = "no PR, task owner, or main comparison evidence"; }
      else if (comparison.status === "comparison-error" || !Number.isInteger(comparison.aheadBy)) { status = "untracked-comparison-error"; reason = "main comparison failed; cleanup classification is blocked until evidence is restored, not a retention mandate"; }
      else if (comparison.aheadBy === 0) { status = "fully-contained-in-main"; safeForOwnerCleanup = true; reason = "branch has no commits ahead of main"; }
      else { status = "untracked-with-unique-commits"; reason = "branch has commits not contained in main; assess only whether any change materially improves the current product, otherwise discard"; }
    }
    const comparison = comparisonByBranch.get(branch.name);
    report.push({ name: branch.name, sha: branch.sha, status, safeForOwnerCleanup, reason, issueNumbers, traceabilityGap, prNumbers: related.map(pr => pr.number).sort((a,b)=>a-b), aheadBy: comparison ? comparison.aheadBy : null, behindBy: comparison ? comparison.behindBy : null, changedPathCount: comparison ? comparison.changedPathCount : null, sensitivePathWarning: !!(comparison && comparison.sensitivePathWarning) });
  }
  report.sort((a,b)=>a.name.localeCompare(b.name));
  const counts = {};
  for (const item of report) counts[item.status] = (counts[item.status] || 0) + 1;
  const cleanupCandidates = errors.length ? [] : report.filter(item => item.safeForOwnerCleanup).map(({name,sha,status,reason,issueNumbers,prNumbers})=>({name,sha,status,reason,issueNumbers,prNumbers}));
  const traceabilityGaps = report.filter(item => item.traceabilityGap).map(({name,sha,status,prNumbers})=>({name,sha,status,prNumbers}));
  return { ok: errors.length === 0, defaultBranch, summary: { totalBranches: branches.length, nonMainBranches: report.length, pullRequests: prs.length, trackedIssues: validIssueNumbers.size, cleanupCandidateCount: cleanupCandidates.length, traceabilityGapCount: traceabilityGaps.length, counts }, branches: report, cleanupCandidates, traceabilityGaps, errors };
}
function main() {
  const file = process.argv[2] || path.join(__dirname, "../tests/fixtures/branch-lifecycle/representative.json");
  let snapshot;
  try { snapshot = JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { process.stderr.write(JSON.stringify({ok:false,errors:["cannot read branch snapshot: "+error.message]})+String.fromCharCode(10)); process.exitCode=2; return; }
  const report = buildBranchLifecycleReport(snapshot);
  if (report.traceabilityGaps && report.traceabilityGaps.length) process.stderr.write("Historical branch traceability gaps: " + report.traceabilityGaps.map(item => item.name).join(", ") + String.fromCharCode(10));
  process.stdout.write(JSON.stringify(report)+String.fromCharCode(10));
  if (!report.ok) process.exitCode=1;
}
if (require.main === module) main();
module.exports = { buildBranchLifecycleReport, supersededByMergedPr, compareLocalRefs };
