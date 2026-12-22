"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { validateAgentEventSnapshot } = require("./agent-event-audit");
const { extractTopLevelMarkedBlock, extractMarkedContent, extractFencedCode, isHexSha, splitLines } = require("./structured-text");
const { requiresUiQuality } = require("./audit-workflow-coalescing");
const START = "<!-- agent-task:v1 -->", END = "<!-- /agent-task:v1 -->";
const RESERVING_STATES = new Set(["ready", "active", "blocked"]);
function metadataFromIssue(issue) {
  const body = typeof issue.body === "string" ? issue.body : "";
  let block;
  try { block = extractTopLevelMarkedBlock(body, START, END); }
  catch (error) { throw new Error("issue #" + issue.number + ": task metadata " + error.message); }
  if (block === null) return null;
  const markedContent = extractMarkedContent(block, START, END);
  if (markedContent === null) throw new Error("issue #" + issue.number + ": task metadata markers are malformed");
  const fenced = extractFencedCode(markedContent, "json");
  if (!fenced.ok) throw new Error("issue #" + issue.number + ": metadata must contain exactly one closed fenced JSON block (" + fenced.reason + ")");
  try { return JSON.parse(fenced.content); }
  catch (error) { throw new Error("issue #" + issue.number + ": invalid task JSON: " + error.message); }
}

function safeWritePath(value) {
  if (typeof value !== "string" || !value || value.includes(String.fromCharCode(92)) || value.startsWith("/")) return false;
  const path = value.endsWith("/") ? value.slice(0, -1) : value;
  return !!path && path.split("/").every(part => part && part !== "." && part !== "..");
}
function pathsOverlap(left, right) {
  const trim = value => { let result = value; while (result.endsWith("/")) result = result.slice(0, -1); return result.toLocaleLowerCase("en-US"); };
  const a = trim(left), b = trim(right);
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}
function explicitlyStacked(childId, child, parentId, parent, context) {
  if (!Array.isArray(child.metadata.dependencies) || !child.metadata.dependencies.includes(parentId)) return false;
  const childIntegration = child.metadata.integration;
  const parentIntegration = parent.metadata.integration;
  if (!childIntegration || !parentIntegration || childIntegration.stackedOn !== parentIntegration.pullRequest) return false;
  const pulls = new Map((context?.pullRequests || []).filter(pr => pr && Number.isInteger(pr.number)).map(pr => [pr.number, pr]));
  const childPr = pulls.get(childIntegration.pullRequest);
  const parentPr = pulls.get(parentIntegration.pullRequest);
  if (!childPr || !parentPr || childPr.state !== "open" || parentPr.state !== "open") return false;
  return childPr.headRef === child.metadata.checkpoint?.branch &&
    parentPr.headRef === parent.metadata.checkpoint?.branch &&
    childPr.baseRef === parentPr.headRef &&
    childPr.baseSha === parentPr.headSha &&
    childIntegration.baseSha === parentPr.headSha;
}
function validateIntegrationQueue(nodes, context) {
  const errors = [], candidates = [], held = [];
  const policy = context && context.policy;
  if (!policy) return { errors, candidates, held, targetBranch: null };
  if (policy.schemaVersion !== 1 || typeof policy.targetBranch !== "string" ||
      !Number.isInteger(policy.maxConcurrentHeldGates) || policy.maxConcurrentHeldGates < 1 ||
      !Array.isArray(policy.requiredChecks) || policy.requiredChecks.length === 0) {
    return { errors: ["merge queue policy is incomplete or invalid"], candidates, held, targetBranch: policy.targetBranch || null };
  }
  const pullRequests = new Map((context.pullRequests || []).filter(pr => pr && Number.isInteger(pr.number)).map(pr => [pr.number, pr]));
  const taskIssueNumbers = new Set([...nodes.entries()]
    .filter(([, node]) => node.issue.state !== "closed" && node.issue.isPullRequest !== true &&
      RESERVING_STATES.has(node.metadata.readiness))
    .map(([number]) => number));
  const openOwners = new Map();
  for (const pr of pullRequests.values()) {
    if (pr.state !== "open" || !Array.isArray(pr.closingIssueNumbers)) continue;
    const pullRequestTargets = pr.closingIssueNumbers.filter(number => pullRequests.has(number));
    if (pullRequestTargets.length) {
      errors.push("PR #" + pr.number + " references PR #" + pullRequestTargets.join(", #") + " as a closing issue; an owning PR must close a GitHub Issue");
    }
    const claimed = pr.closingIssueNumbers.filter(number => taskIssueNumbers.has(number));
    if (!claimed.length) continue;
    if (pr.closingIssueNumbers.length !== 1 || claimed.length !== 1) {
      errors.push("PR #" + pr.number + " must close exactly one leaf task issue; found closing issues " + pr.closingIssueNumbers.map(number => "#" + number).join(", "));
    }
    for (const issueNumber of claimed) {
      const prior = openOwners.get(issueNumber);
      if (prior !== undefined && prior !== pr.number) {
        errors.push("issue #" + issueNumber + " has multiple open owning PRs: #" + prior + " and #" + pr.number);
      } else openOwners.set(issueNumber, pr.number);
      const ownerNode = nodes.get(issueNumber);
      const mappedPr = ownerNode?.metadata.integration?.pullRequest;
      if (mappedPr !== pr.number) {
        errors.push("PR #" + pr.number + " claims issue #" + issueNumber + " but its canonical integration mapping is " + (mappedPr ? "PR #" + mappedPr : "missing"));
      }
    }
  }
  const targetSha = context.targetBranchSha;
  const seenPullRequests = new Set();
  const requiredStatuses = new Set(policy.statuses || []);
  const requiredGateStates = new Set(policy.mergeGateStates || []);
  for (const [number, node] of nodes) {
    const integration = node.metadata.integration;
    if (integration === undefined) continue;
    const prefix = "issue #" + number + ": integration ";
    if (!integration || typeof integration !== "object" || Array.isArray(integration)) {
      errors.push(prefix + "metadata must be an object");
      continue;
    }
    const required = ["pullRequest", "targetBranch", "baseSha", "headSha", "status", "eligible", "blockers", "nextTransition", "mergeGate", "checks", "reviewState"];
    for (const field of required) if (!(field in integration)) errors.push(prefix + "is missing " + field);
    if (!Number.isInteger(integration.pullRequest) || integration.pullRequest < 1) errors.push(prefix + "pullRequest must be a positive integer");
    if (typeof integration.targetBranch !== "string" || integration.targetBranch !== policy.targetBranch) errors.push(prefix + "targetBranch must equal " + policy.targetBranch);
    if (typeof integration.baseSha !== "string" || !isHexSha(integration.baseSha)) errors.push(prefix + "baseSha must be a full SHA-1 or SHA-256 object ID");
    if (typeof integration.headSha !== "string" || !isHexSha(integration.headSha)) errors.push(prefix + "headSha must be a full SHA-1 or SHA-256 object ID");
    if (!requiredStatuses.has(integration.status)) errors.push(prefix + "has an invalid status");
    if (typeof integration.eligible !== "boolean") errors.push(prefix + "eligible must be boolean");
    if (!Array.isArray(integration.blockers) || integration.blockers.some(value => typeof value !== "string" || !value.trim())) errors.push(prefix + "blockers must be an array of non-empty strings");
    if (typeof integration.nextTransition !== "string" || !integration.nextTransition.trim()) errors.push(prefix + "nextTransition must be a non-empty string");
    if (!requiredGateStates.has(integration.mergeGate)) errors.push(prefix + "has an invalid mergeGate state");
    if (!Array.isArray(integration.checks)) errors.push(prefix + "checks must be an array");
    else for (const check of integration.checks) {
      if (!check || typeof check !== "object" || typeof check.name !== "string" || !check.name.trim() ||
          typeof check.headSha !== "string" || !isHexSha(check.headSha) ||
          !["success", "failure", "cancelled", "skipped", "neutral", "timed_out", "action_required", "stale", "pending"].includes(check.conclusion) ||
          !Number.isInteger(check.runId) || check.runId < 1 ||
          (check.runAttempt !== undefined && (!Number.isInteger(check.runAttempt) || check.runAttempt < 1)) ||
          (check.workflowName !== undefined && (typeof check.workflowName !== "string" || !check.workflowName.trim()))) {
        errors.push(prefix + "contains malformed check evidence");
      }
    }
    if (!integration.reviewState || typeof integration.reviewState !== "object" ||
        !["none", "approved", "changes_requested"].includes(integration.reviewState.decision) ||
        !Number.isInteger(integration.reviewState.unresolvedThreads) || integration.reviewState.unresolvedThreads < 0) {
      errors.push(prefix + "reviewState requires a valid decision and non-negative unresolvedThreads");
    }
    if (node.issue.state !== "closed") {
      if (seenPullRequests.has(integration.pullRequest)) errors.push(prefix + "duplicates pull request #" + integration.pullRequest);
      seenPullRequests.add(integration.pullRequest);
    }
    const pr = pullRequests.get(integration.pullRequest);
    if (node.issue.state !== "closed" && node.issue.isPullRequest === true) errors.push(prefix + "canonical task identity must be a GitHub Issue, not a pull request");
    if (node.issue.state !== "closed" && pr && Array.isArray(pr.closingIssueNumbers) &&
        (pr.closingIssueNumbers.length !== 1 || pr.closingIssueNumbers[0] !== number)) {
      errors.push(prefix + "owning PR #" + integration.pullRequest + " must close exactly this issue and no other issue");
    }
    const staleReasons = [];
    const stackedOn = integration.stackedOn === undefined ? null : integration.stackedOn;
    if (stackedOn !== null && (!Number.isInteger(stackedOn) || stackedOn < 1)) errors.push(prefix + "stackedOn must be a positive parent pull-request number");
    if (!pr) staleReasons.push("pull request record is missing");
    else {
      if (pr.baseRef !== policy.targetBranch && stackedOn === null) staleReasons.push("pull request targets " + String(pr.baseRef) + " instead of " + policy.targetBranch);
      if (pr.baseSha !== integration.baseSha) staleReasons.push("pull request base SHA changed");
      if (pr.headSha !== integration.headSha) staleReasons.push("pull request head SHA changed");
      if (pr.headRef !== node.metadata.checkpoint.branch) staleReasons.push("pull request branch does not match the task checkpoint");
      if (pr.state !== "open" && integration.status !== "merged") staleReasons.push("pull request is not open");
      if (integration.status !== "merged" && pr.draft === true) staleReasons.push("pull request is draft");
      if (integration.status !== "merged" && pr.mergeable !== true) staleReasons.push("pull request is not confirmed mergeable");
      if (stackedOn !== null) {
        const parentEntry = [...nodes.entries()].find(([, candidate]) => candidate.metadata.integration?.pullRequest === stackedOn);
        const parentPr = pullRequests.get(stackedOn);
        if (!parentEntry || !parentPr) {
          const message = "stack parent PR #" + stackedOn + " is missing its tracked task/integration record";
          errors.push(prefix + message);
          staleReasons.push(message);
        } else {
          const [parentIssueNumber, parentNode] = parentEntry;
          if (!Array.isArray(node.metadata.dependencies) || !node.metadata.dependencies.includes(parentIssueNumber)) {
            const message = "stack parent issue #" + parentIssueNumber + " is not an explicit task dependency";
            errors.push(prefix + message);
            staleReasons.push(message);
          }
          if (parentPr.headRef !== parentNode.metadata.checkpoint?.branch ||
              pr.baseRef !== parentPr.headRef ||
              pr.baseSha !== parentPr.headSha ||
              integration.baseSha !== parentPr.headSha) {
            const message = "stacked PR base ref/SHA does not exactly match its declared parent PR head";
            errors.push(prefix + message);
            staleReasons.push(message);
          }
        }
      }
    }
    if (stackedOn === null && typeof targetSha === "string" && integration.baseSha !== targetSha) staleReasons.push("target branch SHA changed");
    if (pr && pr.state === "open") {
      if (pr.changedPathsComplete !== true || !Array.isArray(pr.changedPaths)) {
        errors.push(prefix + "requires a complete pull-request changed-file list");
      } else {
        const reservations = Array.isArray(node.metadata.writeSet) ? node.metadata.writeSet : [];
        for (const changedPath of pr.changedPaths) {
          if (!safeWritePath(changedPath)) {
            errors.push(prefix + "contains an unsafe pull-request changed path " + String(changedPath));
          } else if (!reservations.some(reserved => safeWritePath(reserved) && pathsOverlap(changedPath, reserved))) {
            errors.push(prefix + "changed path is outside its reserved write set: " + changedPath);
          }
        }
      }
    }
    const blockers = Array.isArray(integration.blockers) ? integration.blockers : [];
    if (integration.status === "blocked" && blockers.length === 0) errors.push(prefix + "blocked status requires at least one blocker");
    if (integration.status === "queued" && (integration.eligible !== false || integration.mergeGate === "held")) errors.push(prefix + "queued status must be ineligible with a free or released gate");
    if (integration.status === "eligible" && (integration.eligible !== true || integration.mergeGate !== "free" || blockers.length !== 0)) errors.push(prefix + "eligible status requires eligibility, no blockers, and a free gate");
    if (integration.status === "held" && (integration.eligible !== true || integration.mergeGate !== "held" || blockers.length !== 0)) errors.push(prefix + "held status requires eligibility, no blockers, and a held gate");
    if (integration.status === "merged" && (integration.eligible !== false || integration.mergeGate !== "released" || !pr || pr.state !== "closed" || !pr.mergedAt)) errors.push(prefix + "merged status requires an ineligible record, merged PR, and released gate");
    if (integration.mergeGate === "held") held.push({ issue: number, pullRequest: integration.pullRequest, targetBranch: integration.targetBranch });
    if (integration.status === "held" && integration.mergeGate !== "held") errors.push(prefix + "held status must hold the gate");
    if (integration.mergeGate === "held" && integration.status !== "held") errors.push(prefix + "a held gate requires held status");
    if (integration.eligible === true) {
      if (integration.status !== "eligible" && integration.status !== "held") errors.push(prefix + "eligible candidates must be eligible or held");
      if (blockers.length !== 0) errors.push(prefix + "eligible candidates cannot have blockers");
      if (staleReasons.length) errors.push(prefix + "cannot be eligible: " + staleReasons.join("; "));
      if (!pr || pr.state !== "open" || pr.draft !== false || pr.mergeable !== true) errors.push(prefix + "eligible candidates require an open, non-draft, mergeable PR");
      if (!integration.reviewState || integration.reviewState.unresolvedThreads !== 0 ||
          !["none", "approved"].includes(integration.reviewState.decision)) errors.push(prefix + "eligible candidates require resolved review threads and no changes-requested review");
      for (const dependency of Array.isArray(node.metadata.dependencies) ? node.metadata.dependencies : []) {
        const dependencyNode = nodes.get(dependency);
        if (!dependencyNode || dependencyNode.issue.state !== "closed") errors.push(prefix + "cannot be eligible while dependency #" + dependency + " is missing or open");
      }
      const checks = Array.isArray(integration.checks) ? integration.checks : [];
      const uiQualityRequired = !pr || pr.changedPathsComplete !== true ||
        requiresUiQuality(pr.changedPaths || []);
      const requiredChecks = policy.requiredChecks.filter(name =>
        name !== "Deterministic UI quality" || uiQualityRequired
      );
      for (const requiredName of requiredChecks) {
        const check = checks.find(item => item && item.name === requiredName && item.headSha === integration.headSha && item.conclusion === "success" && Number.isInteger(item.runId) && item.runId > 0);
        if (!check) errors.push(prefix + "is missing successful exact-head check evidence for " + requiredName);
      }
    }
    if (integration.status === "held" && integration.eligible === true && !staleReasons.length) {
      candidates.push({ issue: number, pullRequest: integration.pullRequest, status: integration.status, eligible: true, mergeGate: integration.mergeGate, baseSha: integration.baseSha, headSha: integration.headSha, blockers, nextTransition: integration.nextTransition, staleReasons });
    } else {
      candidates.push({ issue: number, pullRequest: integration.pullRequest, status: integration.status, eligible: integration.eligible, mergeGate: integration.mergeGate, baseSha: integration.baseSha, headSha: integration.headSha, blockers, nextTransition: integration.nextTransition, staleReasons });
    }
  }
  for (const [number, node] of nodes) {
    if (node.issue.state === "closed" || node.metadata.integration || node.issue.isPullRequest === true || !RESERVING_STATES.has(node.metadata.readiness)) continue;
    const branch = node.metadata.checkpoint && node.metadata.checkpoint.branch;
    if (typeof branch !== "string") continue;
    const matching = [...pullRequests.values()].find(pr => pr.state === "open" && pr.baseRef === policy.targetBranch && pr.headRef === branch);
    if (matching) errors.push("issue #" + number + ": open PR #" + matching.number + " matches the task branch but has no integration queue record");
  }
  if (held.length > policy.maxConcurrentHeldGates) errors.push("merge queue holds " + held.length + " gates; maximum is " + policy.maxConcurrentHeldGates);
  return { errors, candidates, held, targetBranch: policy.targetBranch, targetBranchSha: targetSha || null };
}
function validateTaskGraph(issues, integrationContext = null) {
  const errors = [];
  if (!Array.isArray(issues)) return ["issue snapshot must be an array"];
  const nodes = new Map();
  for (const issue of issues) {
    if (!issue || !Number.isInteger(issue.number) || issue.number < 1) { errors.push("each issue must have a positive integer number"); continue; }
    if (nodes.has(issue.number)) { errors.push("duplicate issue number in snapshot: #" + issue.number); continue; }
    let metadata;
    try { metadata = metadataFromIssue(issue); } catch (error) { errors.push(error.message); continue; }
    if (metadata === null) continue;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) { errors.push("issue #" + issue.number + ": task metadata must be an object"); continue; }
    if (metadata.schemaVersion !== 1) errors.push("issue #" + issue.number + ": schemaVersion must be 1");
    if (metadata.issue !== issue.number) errors.push("issue #" + issue.number + ": metadata issue must match GitHub issue number");
    if (!(metadata.parent === null || (Number.isInteger(metadata.parent) && metadata.parent > 0))) errors.push("issue #" + issue.number + ": parent must be null or a positive issue number");
    for (const field of ["children", "dependencies", "writeSet", "sharedResources", "blockers"]) if (!Array.isArray(metadata[field])) errors.push("issue #" + issue.number + ": " + field + " must be an array");
    for (const field of ["children", "dependencies"]) if (Array.isArray(metadata[field])) {
      if (new Set(metadata[field]).size !== metadata[field].length) errors.push("issue #" + issue.number + ": " + field + " contains duplicates");
      if (metadata[field].some(value => !Number.isInteger(value) || value < 1)) errors.push("issue #" + issue.number + ": " + field + " must contain positive issue numbers");
    }
    for (const path of Array.isArray(metadata.writeSet) ? metadata.writeSet : []) if (!safeWritePath(path)) errors.push("issue #" + issue.number + ": unsafe writeSet path " + String(path));
    for (const resource of Array.isArray(metadata.sharedResources) ? metadata.sharedResources : []) if (typeof resource !== "string" || !resource.trim()) errors.push("issue #" + issue.number + ": sharedResources must contain non-empty strings");
    for (const blocker of Array.isArray(metadata.blockers) ? metadata.blockers : []) if (typeof blocker !== "string") errors.push("issue #" + issue.number + ": blockers must contain strings");
    if (!["ready", "active", "queued", "blocked"].includes(metadata.readiness)) errors.push("issue #" + issue.number + ": invalid readiness state");
    if (metadata.readiness === "blocked" && (!Array.isArray(metadata.blockers) || metadata.blockers.length === 0)) errors.push("issue #" + issue.number + ": blocked readiness requires at least one blocker");
    if (!metadata.checkpoint || typeof metadata.checkpoint !== "object" || ["state", "branch", "base", "nextAction"].some(key => typeof metadata.checkpoint[key] !== "string" || !metadata.checkpoint[key].trim()) || (typeof metadata.checkpoint?.base === "string" && metadata.checkpoint.base.length < 7)) errors.push("issue #" + issue.number + ": checkpoint requires state, branch, base (at least 7 characters), and nextAction");
    if (metadata.checkpoint?.branch === "plan-only" && (metadata.readiness !== "queued" || (Array.isArray(metadata.writeSet) && metadata.writeSet.length > 0) || (Array.isArray(metadata.sharedResources) && metadata.sharedResources.length > 0) || metadata.integration)) errors.push("issue #" + issue.number + ": plan-only checkpoint is only valid for queued tasks with no write set, shared resources, or integration record");
    nodes.set(issue.number, { issue, metadata });
  }
  const issueRecords = new Map(issues.filter(issue => issue && Number.isInteger(issue.number)).map(issue => [issue.number, issue]));
  for (const [number, node] of nodes) {
    // Closed tasks are historical records, not active graph nodes. Their
    // archived parent/child links need not keep an otherwise retired graph alive.
    if (node.issue.state === "closed") continue;
    const parent = node.metadata.parent, children = node.metadata.children;
    if (parent !== null) {
      const parentNode = nodes.get(parent);
      const parentIssue = issueRecords.get(parent);
      if (parentIssue && parentIssue.state === "closed") {
        errors.push("issue #" + number + ": active task cannot remain under closed parent #" + parent);
      } else if (!parentNode && (!parentIssue || parentIssue.state !== "closed")) {
        errors.push("issue #" + number + ": parent #" + parent + " is not in the active task graph");
      } else if (parentNode && (!Array.isArray(parentNode.metadata.children) || !parentNode.metadata.children.includes(number))) {
        errors.push("issue #" + number + ": parent #" + parent + " does not list this child");
      }
    }
    for (const child of Array.isArray(children) ? children : []) {
      const childNode = nodes.get(child);
      const childIssue = issueRecords.get(child);
      if (childNode && childNode.issue.state !== "closed" && childNode.metadata.parent !== number) {
        errors.push("issue #" + number + ": child #" + child + " does not point back to this parent");
      } else if (!childNode && (!childIssue || childIssue.state !== "closed")) {
        errors.push("issue #" + number + ": child #" + child + " is not in the active task graph");
      }
    }
  }
  const visiting = new Set(), visited = new Set();
  function visit(number, trail) { if (visiting.has(number)) { errors.push("issue hierarchy cycle: " + [...trail, number].map(x => "#" + x).join(" -> ")); return; } if (visited.has(number)) return; visiting.add(number); const node = nodes.get(number); for (const child of node && Array.isArray(node.metadata.children) ? node.metadata.children : []) if (nodes.has(child)) visit(child, [...trail, number]); visiting.delete(number); visited.add(number); }
  for (const number of nodes.keys()) visit(number, []);
  const reserving = [...nodes.entries()].filter(([, node]) => node.issue.state !== "closed" && RESERVING_STATES.has(node.metadata.readiness));
  for (let i = 0; i < reserving.length; i++) for (let j = i + 1; j < reserving.length; j++) {
    const [leftId, left] = reserving[i], [rightId, right] = reserving[j];
    const lp = Array.isArray(left.metadata.writeSet) ? left.metadata.writeSet : [], rp = Array.isArray(right.metadata.writeSet) ? right.metadata.writeSet : [];
    const validStack = explicitlyStacked(leftId, left, rightId, right, integrationContext) ||
      explicitlyStacked(rightId, right, leftId, left, integrationContext);
    for (const a of lp) for (const b of rp) if (safeWritePath(a) && safeWritePath(b) && pathsOverlap(a, b) && !validStack) {
      errors.push("write-set collision between issues #" + leftId + " and #" + rightId + ": " + a + " <> " + b);
    }
    const ls = Array.isArray(left.metadata.sharedResources) ? left.metadata.sharedResources : [], rs = Array.isArray(right.metadata.sharedResources) ? right.metadata.sharedResources : [];
    for (const a of ls) for (const b of rs) if (typeof a === "string" && a && a === b) errors.push("shared-resource collision between issues #" + leftId + " and #" + rightId + ": " + a);
  }
  if (integrationContext) {
    const integration = validateIntegrationQueue(nodes, integrationContext);
    errors.push(...integration.errors);
  }
  return errors;
}
function buildTaskQueue(issues, integrationContext = null) {
  const errors = validateTaskGraph(issues, integrationContext);
  const allIssues = new Map((Array.isArray(issues) ? issues : []).filter(issue => issue && Number.isInteger(issue.number)).map(issue => [issue.number, issue]));
  const readyCandidates = [], deferredCandidates = [];
  for (const issue of Array.isArray(issues) ? issues : []) {
    let metadata;
    try { metadata = metadataFromIssue(issue); } catch { continue; }
    if (!metadata || issue.state === "closed" || (Array.isArray(metadata.children) && metadata.children.length > 0)) continue;
    const reasons = [];
    if (metadata.readiness !== "ready") reasons.push("readiness is " + metadata.readiness);
    for (const blocker of Array.isArray(metadata.blockers) ? metadata.blockers : []) reasons.push("blocker: " + blocker);
    if (metadata.integration && metadata.integration.eligible !== true) reasons.push("integration status is " + metadata.integration.status);
    if (metadata.integration && metadata.integration.mergeGate === "held") reasons.push("main merge gate is held for PR #" + metadata.integration.pullRequest);
    for (const dependency of Array.isArray(metadata.dependencies) ? metadata.dependencies : []) {
      const dependencyIssue = allIssues.get(dependency);
      if (!dependencyIssue) reasons.push("dependency #" + dependency + " is missing from the issue snapshot");
      else if (dependencyIssue.state !== "closed") reasons.push("dependency #" + dependency + " is " + dependencyIssue.state);
    }
    if (errors.length) reasons.push("task graph validation failed; resolve graph diagnostics first");
    const candidate = { issue: issue.number, title: issue.title || "", writeSet: Array.isArray(metadata.writeSet) ? metadata.writeSet : [] };
    if (reasons.length === 0) readyCandidates.push(candidate);
    else deferredCandidates.push({ ...candidate, reasons });
  }
  readyCandidates.sort((a, b) => a.issue - b.issue);
  deferredCandidates.sort((a, b) => a.issue - b.issue);
  const integrationQueue = integrationContext ? validateIntegrationQueue(
    new Map((Array.isArray(issues) ? issues : []).map(issue => {
      let metadata;
      try { metadata = metadataFromIssue(issue); } catch { metadata = null; }
      return [issue.number, { issue, metadata }];
    }).filter(([, node]) => node.metadata)),
    integrationContext
  ) : { candidates: [], held: [], targetBranch: null, targetBranchSha: null };
  return { readyCandidates, deferredCandidates, integrationCandidates: integrationQueue.candidates, heldGates: integrationQueue.held, targetBranch: integrationQueue.targetBranch, targetBranchSha: integrationQueue.targetBranchSha };
}
function main() {
  const file = process.argv[2] || path.join(__dirname, "../tests/fixtures/agent-task-graph/valid-disjoint.json");
  const policyFile = process.argv[3] || path.join(__dirname, "../agent-merge-queue.json");
  const eventFile = process.argv[4] || null;
  let snapshot, policy, eventSnapshot = null, remediationManifest = null;
  try {
    snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
    policy = JSON.parse(fs.readFileSync(policyFile, "utf8"));
    if (eventFile) {
      eventSnapshot = JSON.parse(fs.readFileSync(eventFile, "utf8"));
      remediationManifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/agent-event-remediations.json"), "utf8"));
    }
  } catch (error) {
    process.stderr.write(JSON.stringify({ ok: false, errors: ["cannot read issue snapshot, merge queue policy, event snapshot, or commit-trailer remediation manifest: " + error.message] }) + String.fromCharCode(10));
    process.exitCode = 2;
    return;
  }
  const issues = Array.isArray(snapshot) ? snapshot : snapshot.issues;
  const integrationContext = Array.isArray(snapshot) ? { policy } : {
    policy,
    pullRequests: snapshot.pullRequests || [],
    targetBranchSha: snapshot.targetBranchSha
  };
  const errors = validateTaskGraph(issues, integrationContext);
  const eventAudit = eventSnapshot ? validateAgentEventSnapshot(eventSnapshot, remediationManifest) : null;
  // Historical event-provenance defects are reported, but do not block unrelated
  // product integration. Current task graph and merge-queue invariants stay blocking.
  const eventAuditWarnings = eventAudit ? eventAudit.errors.slice() : [];
  const trackedIssues = Array.isArray(issues) ? issues.filter(issue => { try { return metadataFromIssue(issue) !== null; } catch { return true; } }).length : 0;
  const queue = buildTaskQueue(issues, integrationContext);
  process.stdout.write(JSON.stringify({
    ok: errors.length === 0,
    trackedIssues,
    readyCandidates: queue.readyCandidates,
    deferredCandidates: queue.deferredCandidates,
    integrationCandidates: queue.integrationCandidates,
    heldGates: queue.heldGates,
    targetBranch: queue.targetBranch,
    targetBranchSha: queue.targetBranchSha,
    eventAudit: eventAudit ? { ...eventAudit, errors: eventAuditWarnings } : null,
    warnings: eventAuditWarnings.map(error => "event audit: " + error),
    errors
  }) + String.fromCharCode(10));
  if (errors.length) process.exitCode = 1;
}
if (require.main === module) main();
module.exports = { metadataFromIssue, pathsOverlap, validateTaskGraph, validateIntegrationQueue, buildTaskQueue };
