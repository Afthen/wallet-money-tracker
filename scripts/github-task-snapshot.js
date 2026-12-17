"use strict";

const { parseEventMetadata } = require("./agent-event-metadata");
const { createEvidenceCache, getCommitInventory, putCommitInventory, getWorkflowRun, putWorkflowRun } = require("./agent-evidence-cache");
const { extractTopLevelMarkedBlock, extractMarkedContent, extractFencedCode, isDecimalInteger, isHexSha, parseKnownTrailers, scanIssueReferences } = require("./structured-text");
const { enrichWorkflowRunEvidence } = require("./agent-workflow-run-lookup");

const TASK_MARKER = "<!-- agent-task:v1 -->";
const TASK_END = "<!-- /agent-task:v1 -->";
const AUTHORED_MARKER = "<!-- authored-by:assistant -->";
const EVENT_MARKER = "<!-- agent-event:v1 -->";

const REPOSITORY_QUERY = [
  "query($owner:String!,$repo:String!,$issueCursor:String,$pullCursor:String) {",
  "  repository(owner:$owner,name:$repo) {",
  "    defaultBranchRef { name target { oid } }",
  "    issues(first:100,after:$issueCursor,states:[OPEN,CLOSED]) {",
  "      nodes { number title state body createdAt updatedAt author { login } comments(first:100) { nodes { databaseId body createdAt author { login } } pageInfo { hasNextPage endCursor } } }",
  "      pageInfo { hasNextPage endCursor }",
  "    }",
  "    pullRequests(first:100,after:$pullCursor,states:[OPEN,CLOSED,MERGED]) {",
  "      nodes { number title state body createdAt updatedAt author { login } isDraft headRefName headRefOid headRepository { nameWithOwner } baseRefName baseRefOid mergedAt mergeCommit { oid } mergeable reviewDecision comments(first:100) { nodes { databaseId body createdAt author { login } } pageInfo { hasNextPage endCursor } } reviews(first:100) { nodes { databaseId body submittedAt state author { login } } pageInfo { hasNextPage endCursor } } reviewThreads(first:10) { nodes { id comments(first:10) { nodes { databaseId body createdAt author { login } } pageInfo { hasNextPage endCursor } } } pageInfo { hasNextPage endCursor } } closingIssuesReferences(first:100) { nodes { number } pageInfo { hasNextPage } } }",
  "      pageInfo { hasNextPage endCursor }",
  "    }",
  "  }",
  "  rateLimit { remaining resetAt cost }",
  "}"
].join("\n");

function extractTopLevelTaskBlock(body) {
  try {
    const block = extractTopLevelMarkedBlock(body, TASK_MARKER, TASK_END);
    return block === null ? { found: false } : { found: true, block };
  } catch {
    return { found: true, error: true };
  }
}

function parseTaskMetadata(body) {
  const text = typeof body === "string" ? body : "";
  const extracted = extractTopLevelTaskBlock(text);
  if (!extracted.found || extracted.error) return extracted;
  const markedContent = extractMarkedContent(extracted.block, TASK_MARKER, TASK_END);
  if (markedContent === null) return { found: true, error: true };
  const fenced = extractFencedCode(markedContent, "json");
  if (!fenced.ok) return { found: true, error: true };
  try {
    return { found: true, metadata: JSON.parse(fenced.content.trim()) };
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
    if (typeof pr.body === "string" && (pr.body.includes(TASK_MARKER) || pr.body.includes(AUTHORED_MARKER) || pr.body.includes(EVENT_MARKER))) numbers.add(pr.number);
  }
  return numbers;
}

function eventTrackedPullRequestNumbers(issues, pullRequests) {
  const numbers = new Set();
  for (const issue of issues) {
    const parsed = parseTaskMetadata(issue.body);
    const number = parsed.metadata && parsed.metadata.integration && parsed.metadata.integration.pullRequest;
    if (Number.isInteger(number) && number > 0) numbers.add(number);
  }
  const activation = pullRequests.find(pr => pr.number === 380);
  const effectiveAt = activation && activation.mergedAt ? Date.parse(activation.mergedAt) : Number.POSITIVE_INFINITY;
  for (const pr of pullRequests) {
    const body = typeof pr.body === "string" ? pr.body : "";
    const assistantAuthored = body.includes(AUTHORED_MARKER) || body.includes(EVENT_MARKER);
    const createdAfter = typeof pr.createdAt === "string" && Date.parse(pr.createdAt) > effectiveAt;
    const mergedAfter = typeof pr.mergedAt === "string" && Date.parse(pr.mergedAt) > effectiveAt;
    if (assistantAuthored && (pr.number === 380 || createdAfter || mergedAfter)) numbers.add(pr.number);
  }
  return numbers;
}

function buildDetailsQuery(numbers) {
  const fields = numbers.map((number, index) => [
    "    pr" + index + ": pullRequest(number:" + number + ") {",
    "      number",
    "      files(first:100) { nodes { path } pageInfo { hasNextPage endCursor } }",
    "      reviewThreads(first:10) { nodes { isResolved } pageInfo { hasNextPage endCursor } }",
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

function buildEventCommitsQuery(numbers) {
  const cursorVariables = numbers.map((_, index) => "$cursor" + index + ":String").join(",");
  const fields = numbers.map((number, index) => [
    "    pr" + index + ": pullRequest(number:" + number + ") {",
    "      number",
    "      commits(first:100,after:$cursor" + index + ") { nodes { commit { oid message authoredDate committedDate author { user { login } } committer { user { login } } } } pageInfo { hasNextPage endCursor } }",
    "      mergeCommit { oid message authoredDate committedDate author { user { login } } committer { user { login } } parents(first:2) { nodes { oid } } }",
    "    }"
  ].join("\n")).join("\n");
  return [
    "query($owner:String!,$repo:String!," + cursorVariables + ") {",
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

async function listPullRequestCommits(rest, owner, repo, pullNumber) {
  if (!rest || !rest.pulls || typeof rest.pulls.listCommits !== "function") throw new TypeError("A REST pulls client is required to capture PR commits.");
  const commits = [];
  for (let page = 1; page <= 100; page += 1) {
    const response = await rest.pulls.listCommits({ owner, repo, pull_number: pullNumber, per_page: 100, page });
    const records = response && response.data;
    if (!Array.isArray(records)) throw new Error("Commit list for PR #" + pullNumber + " was incomplete.");
    commits.push(...records.map(normalizeCommitRecord));
    if (records.length < 100) return commits;
  }
  throw new Error("Commit list for PR #" + pullNumber + " exceeded 100 pages.");
}

function normalizeCommitRecord(record) {
  const commit = record && record.commit ? record.commit : {};
  const author = commit.author || {};
  const committer = commit.committer || {};
  return {
    sha: record && record.sha ? record.sha : null,
    message: typeof commit.message === "string" ? commit.message : "",
    authorLogin: record && record.author && record.author.login ? record.author.login : null,
    committerLogin: record && record.committer && record.committer.login ? record.committer.login : null,
    authoredAt: author.date || null,
    committedAt: committer.date || null,
    parentShas: Array.isArray(record && record.parents) ? record.parents.map(parent => parent.sha).filter(Boolean) : []
  };
}

async function captureWorkflowRunsRest(rest, owner, repo, issues, pullRequests = [], commitsByNumber = new Map(), mergeCommitsByNumber = new Map()) {
  if (!rest || !rest.actions || typeof rest.actions.listWorkflowRunsForRepo !== "function") {
    throw new TypeError("A REST Actions client with listWorkflowRunsForRepo is required to capture workflow runs.");
  }
  const ids = new Set();
  const headShaByRunId = new Map();
  const requestedAttempts = new Map();
  const prByNumber = new Map(pullRequests.map(pr => [pr.number, pr]));
  const rememberRun = (runId, headSha) => {
    if (!Number.isInteger(runId) || runId < 1) return;
    ids.add(runId);
    if (isHexSha(headSha)) {
      const existing = headShaByRunId.get(runId);
      if (!existing || existing === headSha) headShaByRunId.set(runId, headSha);
    }
  };
  for (const issue of issues) {
    const parsed = parseTaskMetadata(issue.body);
    const metadata = parsed.metadata;
    const checks = metadata && metadata.integration && metadata.integration.checks;
    const associatedPr = metadata && metadata.integration
      ? prByNumber.get(metadata.integration.pullRequest)
      : null;
    if (!Array.isArray(checks)) continue;
    for (const check of checks) {
      if (!check || !Number.isInteger(check.runId) || check.runId < 1) continue;
      rememberRun(check.runId, check.headSha || (associatedPr && associatedPr.headSha));
      if (Number.isInteger(check.runAttempt) && check.runAttempt > 0) {
        if (!requestedAttempts.has(check.runId)) requestedAttempts.set(check.runId, new Set());
        requestedAttempts.get(check.runId).add(check.runAttempt);
      }
    }
  }
  for (const issue of issues) {
    const body = typeof issue.body === "string" ? issue.body : "";
    if (!body.includes("<!-- agent-event:v1 -->")) continue;
    try {
      const event = parseEventMetadata(body);
      if (typeof event.runId === "string" && isDecimalInteger(event.runId)) {
        const parsed = parseTaskMetadata(body);
        const associatedPr = parsed.metadata && parsed.metadata.integration
          ? prByNumber.get(parsed.metadata.integration.pullRequest)
          : null;
        rememberRun(Number(event.runId), associatedPr && associatedPr.headSha);
      }
    } catch {}
  }
  for (const pr of pullRequests) {
    const body = typeof pr.body === "string" ? pr.body : "";
    if (!body.includes("<!-- agent-event:v1 -->")) continue;
    try {
      const event = parseEventMetadata(body);
      if (typeof event.runId === "string" && isDecimalInteger(event.runId)) rememberRun(Number(event.runId), pr.headSha);
    } catch {}
  }
  const addRunIdFromMessage = (message, headSha) => {
    const trailers = parseKnownTrailers(message, new Set(["Run-Id"]));
    const runId = trailers.values["Run-Id"];
    if (!trailers.duplicates.includes("Run-Id") && isDecimalInteger(runId)) rememberRun(Number(runId), headSha);
  };
  for (const [number, commits] of commitsByNumber) {
    const pr = prByNumber.get(number);
    for (const commit of commits) addRunIdFromMessage(commit.message, pr && pr.headRefOid);
  }
  for (const [number, commit] of mergeCommitsByNumber) {
    const pr = prByNumber.get(number);
    if (commit && !commit.unavailable) addRunIdFromMessage(commit.message, pr && pr.headRefOid);
  }

  const runsById = new Map();
  const headShas = [...new Set(headShaByRunId.values())].sort();
  for (const headSha of headShas) {
    let page = 1;
    while (true) {
      const response = await rest.actions.listWorkflowRunsForRepo({ owner, repo, head_sha: headSha, per_page: 100, page });
      const pageRuns = response && response.data && Array.isArray(response.data.workflow_runs)
        ? response.data.workflow_runs
        : null;
      if (!pageRuns) throw new Error("workflow-run list response was incomplete for head SHA " + headSha);
      for (const run of pageRuns) {
        if (run && Number.isInteger(Number(run.id)) && ids.has(Number(run.id))) runsById.set(Number(run.id), run);
      }
      const headRunIds = [...ids].filter(id => headShaByRunId.get(id) === headSha);
      if (headRunIds.every(id => runsById.has(id)) || pageRuns.length < 100) break;
      page += 1;
      if (page > 10) throw new Error("workflow-run inventory for head SHA " + headSha + " exceeded 10 pages");
    }
  }

  const runs = [];
  const earliestKnownRunId = runsById.size ? Math.min(...runsById.keys()) : null;
  for (const id of [...ids].sort((a, b) => a - b)) {
    try {
      let run = runsById.get(id);
      if (!run && headShaByRunId.has(id)) {
        runs.push({ id, unavailable: true, error: "workflow run was not present in the repository inventory for recorded head SHA " + headShaByRunId.get(id) });
        continue;
      }
      if (!run && earliestKnownRunId !== null && id < earliestKnownRunId) {
        runs.push({ id, legacy: true, preActivation: true });
        continue;
      }
      if (!run && typeof rest.actions.getWorkflowRun === "function") {
        const response = await rest.actions.getWorkflowRun({ owner, repo, run_id: id });
        run = response && response.data;
      }
      if (!run || Number(run.id) !== id) throw new Error("workflow run was not found in the per-head repository inventory");
      const attempts = [];
      for (const attemptNumber of [...(requestedAttempts.get(id) || [])].sort((a, b) => a - b)) {
        if (typeof rest.actions.getWorkflowRunAttempt !== "function") throw new TypeError("A REST Actions client with getWorkflowRunAttempt is required for explicit runAttempt evidence.");
        const attemptResponse = await rest.actions.getWorkflowRunAttempt({ owner, repo, run_id: id, attempt_number: attemptNumber });
        const attempt = attemptResponse && attemptResponse.data;
        if (!attempt || Number(attempt.id) !== id || Number(attempt.run_attempt) !== attemptNumber) throw new Error("workflow run attempt response did not match requested run ID/attempt");
        attempts.push({
          runAttempt: attemptNumber,
          name: attempt.name || run.name || null,
          event: attempt.event || run.event || null,
          headSha: attempt.head_sha || null,
          status: attempt.status || null,
          conclusion: attempt.conclusion || null,
          createdAt: attempt.created_at || null,
          updatedAt: attempt.updated_at || null,
          pullRequests: Array.isArray(attempt.pull_requests) ? attempt.pull_requests.map(item => item.number).filter(Number.isInteger) : []
        });
      }
      runs.push({
        id,
        name: run.name || null,
        event: run.event || null,
        headSha: run.head_sha || null,
        status: run.status || null,
        conclusion: run.conclusion || null,
        createdAt: run.created_at || null,
        updatedAt: run.updated_at || null,
        runAttempt: Number.isInteger(run.run_attempt) ? run.run_attempt : null,
        attempts,
        workflowId: Number.isInteger(run.workflow_id) ? run.workflow_id : null,
        actorLogin: run.actor && run.actor.login ? run.actor.login : null,
        triggeringActorLogin: run.triggering_actor && run.triggering_actor.login ? run.triggering_actor.login : null,
        pullRequests: Array.isArray(run.pull_requests) ? run.pull_requests.map(item => item.number).filter(Number.isInteger) : []
      });
    } catch (error) {
      runs.push({ id, unavailable: true, error: String(error && error.message ? error.message : error) });
    }
  }
  return runs;
}



function buildWorkflowRunsQuery(headShas) {
  const declarations = headShas.flatMap((_, index) => [
    "$sha" + index + ":GitObjectID!",
    "$cursor" + index + ":String"
  ]).join(",");
  const fields = headShas.map((_, index) => [
    "    commit" + index + ": object(oid:$sha" + index + ") {",
    "      ... on Commit {",
    "        checkSuites(first:100,after:$cursor" + index + ") {",
    "          nodes { status conclusion createdAt updatedAt creator { login } workflowRun { databaseId event runAttempt createdAt updatedAt workflow { databaseId name } } }",
    "          pageInfo { hasNextPage endCursor }",
    "        }",
    "      }",
    "    }"
  ].join("\n")).join("\n");
  return [
    "query($owner:String!,$repo:String!," + declarations + ") {",
    "  repository(owner:$owner,name:$repo) {",
    fields,
    "  }",
    "  rateLimit { remaining resetAt cost }",
    "}"
  ].join("\n");
}

async function captureWorkflowRuns(graphqlOrRest, owner, repo, issues, pullRequests = [], commitsByNumber = new Map(), mergeCommitsByNumber = new Map(), restFallback = null, rateLimits = [], evidenceCache = null, cacheMetrics = null) {
  // Compatibility for focused REST-adapter unit tests. Production snapshots use
  // the GraphQL check-suite index, avoiding one REST inventory request per SHA.
  if (typeof graphqlOrRest !== "function") {
    return captureWorkflowRunsRest(graphqlOrRest, owner, repo, issues, pullRequests, commitsByNumber, mergeCommitsByNumber);
  }
  const graphql = graphqlOrRest;
  const ids = new Set();
  const headShaByRunId = new Map();
  const requestedAttempts = new Map();
  const checkRunIds = new Set();
  const metrics = cacheMetrics || { workflowRunHits: 0, workflowRunMisses: 0 };
  const prByNumber = new Map(pullRequests.map(pr => [pr.number, pr]));
  const rememberRun = (runId, headSha) => {
    if (!Number.isInteger(runId) || runId < 1) return;
    ids.add(runId);
    if (isHexSha(headSha)) {
      const existing = headShaByRunId.get(runId);
      if (!existing || existing === headSha) headShaByRunId.set(runId, headSha);
    }
  };
  for (const issue of issues) {
    const parsed = parseTaskMetadata(issue.body);
    const metadata = parsed.metadata;
    const checks = metadata && metadata.integration && metadata.integration.checks;
    const associatedPr = metadata && metadata.integration ? prByNumber.get(metadata.integration.pullRequest) : null;
    if (!Array.isArray(checks)) continue;
    for (const check of checks) {
      if (!check || !Number.isInteger(check.runId) || check.runId < 1) continue;
      rememberRun(check.runId, check.headSha || (associatedPr && associatedPr.headRefOid));
      checkRunIds.add(check.runId);
      if (Number.isInteger(check.runAttempt) && check.runAttempt > 0) {
        if (!requestedAttempts.has(check.runId)) requestedAttempts.set(check.runId, new Set());
        requestedAttempts.get(check.runId).add(check.runAttempt);
      }
    }
  }
  for (const issue of issues) {
    const body = typeof issue.body === "string" ? issue.body : "";
    if (!body.includes("<!-- agent-event:v1 -->")) continue;
    try {
      const event = parseEventMetadata(body);
      if (typeof event.runId === "string" && isDecimalInteger(event.runId)) {
        const parsed = parseTaskMetadata(body);
        const associatedPr = parsed.metadata && parsed.metadata.integration ? prByNumber.get(parsed.metadata.integration.pullRequest) : null;
        const checkpoint = parsed.metadata && parsed.metadata.checkpoint;
        const sourceSha = checkpoint && (checkpoint.sourceSha || checkpoint.base || checkpoint.headSha || checkpoint.head);
        rememberRun(Number(event.runId), (associatedPr && associatedPr.headRefOid) || sourceSha);
      }
    } catch {}
  }
  for (const pr of pullRequests) {
    const body = typeof pr.body === "string" ? pr.body : "";
    if (!body.includes("<!-- agent-event:v1 -->")) continue;
    try {
      const event = parseEventMetadata(body);
      if (typeof event.runId === "string" && isDecimalInteger(event.runId)) rememberRun(Number(event.runId), pr.headRefOid);
    } catch {}
  }
  const addRunIdFromMessage = (message, headSha) => {
    const trailers = parseKnownTrailers(message, new Set(["Run-Id"]));
    const runId = trailers.values["Run-Id"];
    if (!trailers.duplicates.includes("Run-Id") && isDecimalInteger(runId)) rememberRun(Number(runId), headSha);
  };
  for (const [number, commits] of commitsByNumber) {
    const pr = prByNumber.get(number);
    for (const commit of commits) addRunIdFromMessage(commit.message, pr && pr.headSha);
  }
  for (const [number, commit] of mergeCommitsByNumber) {
    const pr = prByNumber.get(number);
    if (commit && !commit.unavailable) addRunIdFromMessage(commit.message, pr && pr.headSha);
  }

  const runsById = new Map();
  for (const id of ids) {
    const cached = getWorkflowRun(
      evidenceCache, id, headShaByRunId.get(id) || null,
      [...(requestedAttempts.get(id) || [])], !checkRunIds.has(id)
    );
    if (cached) {
      runsById.set(id, cached);
      metrics.workflowRunHits = (metrics.workflowRunHits || 0) + 1;
    } else {
      metrics.workflowRunMisses = (metrics.workflowRunMisses || 0) + 1;
    }
  }
  const headShas = [...new Set([...ids]
    .filter(id => !runsById.has(id))
    .map(id => headShaByRunId.get(id))
    .filter(isHexSha))].sort();
  const prsByHeadSha = new Map();
  for (const pr of pullRequests) {
    if (!isHexSha(pr.headRefOid)) continue;
    if (!prsByHeadSha.has(pr.headRefOid)) prsByHeadSha.set(pr.headRefOid, []);
    prsByHeadSha.get(pr.headRefOid).push(pr.number);
  }
  for (let offset = 0; offset < headShas.length; offset += 10) {
    let pending = headShas.slice(offset, offset + 10);
    const cursors = new Map(pending.map(sha => [sha, null]));
    while (pending.length) {
      const variables = { owner, repo };
      pending.forEach((sha, index) => {
        variables["sha" + index] = sha;
        variables["cursor" + index] = cursors.get(sha);
      });
      const response = await graphql(buildWorkflowRunsQuery(pending), variables);
      const data = response && response.data ? response.data : response;
      const repository = data && data.repository;
      if (!repository) throw new Error("GraphQL workflow check-suite inventory was incomplete.");
      if (data.rateLimit) rateLimits.push(data.rateLimit);
      const nextPending = [];
      const nextCursors = new Map();
      pending.forEach((sha, index) => {
        const commit = repository["commit" + index];
        const connection = commit && commit.checkSuites;
        if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) {
          throw new Error("GraphQL check-suite inventory was incomplete for source SHA " + sha + ".");
        }
        for (const suite of connection.nodes) {
          const workflowRun = suite && suite.workflowRun;
          const id = workflowRun && Number(workflowRun.databaseId);
          if (!Number.isInteger(id) || id < 1 || !ids.has(id)) continue;
          // A check suite can be visible from more than one queried commit
          // (notably PR source and synthetic merge refs). Bind a run only to
          // the exact source SHA recorded for that run; never let a later
          // inventory overwrite the authoritative source association.
          if (headShaByRunId.get(id) !== sha) continue;
          const creatorLogin = suite.creator && suite.creator.login ? suite.creator.login : null;
          runsById.set(id, {
            id,
            name: workflowRun.workflow && workflowRun.workflow.name ? workflowRun.workflow.name : null,
            event: workflowRun.event || null,
            headSha: sha,
            status: String(suite.status || "").toLowerCase(),
            conclusion: suite.conclusion ? String(suite.conclusion).toLowerCase() : null,
            createdAt: workflowRun.createdAt || suite.createdAt || null,
            updatedAt: workflowRun.updatedAt || suite.updatedAt || null,
            runAttempt: Number.isInteger(workflowRun.runAttempt) ? workflowRun.runAttempt : null,
            attempts: [],
            workflowId: workflowRun.workflow && Number.isInteger(workflowRun.workflow.databaseId) ? workflowRun.workflow.databaseId : null,
            actorLogin: creatorLogin,
            triggeringActorLogin: creatorLogin,
            pullRequests: prsByHeadSha.get(sha) || []
          });
        }
        if (connection.pageInfo.hasNextPage) {
          if (!connection.pageInfo.endCursor) throw new Error("GraphQL check-suite pagination omitted its cursor for source SHA " + sha + ".");
          nextPending.push(sha);
          nextCursors.set(sha, connection.pageInfo.endCursor);
        }
      });
      pending = nextPending;
      for (const sha of pending) cursors.set(sha, nextCursors.get(sha));
    }
  }

  const runs = [];
  for (const id of [...ids].sort((a, b) => a - b)) {
    let run = runsById.get(id);
    try {
      if (!run && !headShaByRunId.has(id) && restFallback && restFallback.actions && typeof restFallback.actions.getWorkflowRun === "function") {
        const response = await restFallback.actions.getWorkflowRun({ owner, repo, run_id: id });
        const record = response && response.data;
        if (record && Number(record.id) === id) {
          run = {
            id,
            name: record.name || null,
            event: record.event || null,
            headSha: record.head_sha || null,
            status: record.status || null,
            conclusion: record.conclusion || null,
            createdAt: record.created_at || null,
            updatedAt: record.updated_at || null,
            runAttempt: Number.isInteger(record.run_attempt) ? record.run_attempt : null,
            attempts: [],
            workflowId: Number.isInteger(record.workflow_id) ? record.workflow_id : null,
            actorLogin: record.actor && record.actor.login ? record.actor.login : null,
            triggeringActorLogin: record.triggering_actor && record.triggering_actor.login ? record.triggering_actor.login : null,
            pullRequests: Array.isArray(record.pull_requests) ? record.pull_requests.map(item => item.number).filter(Number.isInteger) : []
          };
        }
      }
      if (!run) {
        runs.push({ id, unavailable: true, error: headShaByRunId.has(id)
          ? "workflow run was not present in the GraphQL check-suite inventory for recorded head SHA " + headShaByRunId.get(id)
          : "workflow run could not be resolved from its source-native ID" });
        continue;
      }
      if (headShaByRunId.has(id) && run.headSha && run.headSha !== headShaByRunId.get(id)) {
        runs.push({ id, unavailable: true, error: "workflow run head SHA did not match its recorded source SHA" });
        continue;
      }
      for (const attemptNumber of [...(requestedAttempts.get(id) || [])].sort((a, b) => a - b)) {
        if (Array.isArray(run.attempts) && run.attempts.some(attempt => attempt && attempt.runAttempt === attemptNumber)) continue;
        if (attemptNumber === run.runAttempt) {
          run.attempts.push({
            runAttempt: attemptNumber, name: run.name, event: run.event, headSha: run.headSha,
            status: run.status, conclusion: run.conclusion, createdAt: run.createdAt,
            updatedAt: run.updatedAt, pullRequests: run.pullRequests
          });
        } else if (restFallback && restFallback.actions && typeof restFallback.actions.getWorkflowRunAttempt === "function") {
          const response = await restFallback.actions.getWorkflowRunAttempt({ owner, repo, run_id: id, attempt_number: attemptNumber });
          const attempt = response && response.data;
          if (!attempt || Number(attempt.id) !== id || Number(attempt.run_attempt) !== attemptNumber) {
            throw new Error("workflow run attempt response did not match requested run ID/attempt");
          }
          run.attempts.push({
            runAttempt: attemptNumber, name: attempt.name || run.name, event: attempt.event || run.event,
            headSha: attempt.head_sha || null, status: attempt.status || null, conclusion: attempt.conclusion || null,
            createdAt: attempt.created_at || null, updatedAt: attempt.updated_at || null,
            pullRequests: Array.isArray(attempt.pull_requests) ? attempt.pull_requests.map(item => item.number).filter(Number.isInteger) : []
          });
        } else {
          throw new Error("exact historical workflow run attempt requires the Actions attempt endpoint");
        }
      }
      putWorkflowRun(
        evidenceCache, run, [...(requestedAttempts.get(id) || [])], !checkRunIds.has(id)
      );
      runs.push(run);
    } catch (error) {
      runs.push({ id, unavailable: true, error: String(error && error.message ? error.message : error) });
    }
  }
  return runs;
}

async function listAllCommentPages(method, client, args, label) {
  if (!client || typeof method !== "function") throw new TypeError("A REST client method is required to capture " + label + ".");
  const records = [];
  for (let page = 1; page <= 100; page += 1) {
    const response = await method.call(client, { ...args, per_page: 100, page });
    const values = response && response.data;
    if (!Array.isArray(values)) throw new Error(label + " response was incomplete on page " + page + ".");
    records.push(...values);
    if (values.length < 100) return records;
  }
  throw new Error(label + " exceeded 100 pages; refusing an incomplete snapshot.");
}

function normalizeCommentEvent(record, kind, parentNumber, timestampField) {
  const timestamp = record && record[timestampField] ? record[timestampField] : null;
  if (typeof timestamp !== "string" || !timestamp) {
    throw new Error(kind + " #" + (record && (record.databaseId || record.id) || "unknown") + " is missing its source-native " + timestampField + " timestamp.");
  }
  const author = record && (record.user || record.author);
  return {
    id: record && Number.isInteger(record.id) ? record.id : record && Number.isInteger(record.databaseId) ? record.databaseId : null,
    kind,
    parentNumber,
    body: record && typeof record.body === "string" ? record.body : "",
    createdAt: timestamp,
    submittedAt: kind === "pull_request_review" ? timestamp : null,
    authorLogin: author && author.login ? author.login : null
  };
}

function buildCommentReviewPageQuery(entries) {
  const declarations = [
    ...(entries.some(entry => entry.source !== "thread") ? ["$owner:String!", "$repo:String!"] : []),
    ...entries.flatMap((entry, index) => [
      "$cursor" + index + ":String",
      ...(entry.source === "thread" ? ["$threadId" + index + ":ID!"] : [])
    ])
  ].join(",");
  const repositoryFields = [];
  const rootFields = [];
  entries.forEach((entry, index) => {
    if (entry.source === "thread") {
      rootFields.push("  page" + index + ": node(id:$threadId" + index + ") { ... on PullRequestReviewThread { comments(first:100,after:$cursor" + index +
        ") { nodes { databaseId body createdAt author { login } } pageInfo { hasNextPage endCursor } } } }");
      return;
    }
    const root = entry.source === "issue"
      ? "issue(number:" + entry.parentNumber + ")"
      : "pullRequest(number:" + entry.parentNumber + ")";
    if (entry.kind === "review_thread_page") {
      repositoryFields.push("    page" + index + ": " + root + " { reviewThreads(first:10,after:$cursor" + index +
        ") { nodes { id comments(first:10) { nodes { databaseId body createdAt author { login } } pageInfo { hasNextPage endCursor } } } pageInfo { hasNextPage endCursor } } }");
      return;
    }
    const connection = entry.kind === "pull_request_review" ? "reviews" : "comments";
    const nodes = entry.kind === "pull_request_review"
      ? "databaseId body submittedAt state author { login }"
      : "databaseId body createdAt author { login }";
    repositoryFields.push("    page" + index + ": " + root + " { " + connection +
      "(first:100,after:$cursor" + index + ") { nodes { " + nodes +
      " } pageInfo { hasNextPage endCursor } } }");
  });
  return [
    "query(" + (entries.some(entry => entry.source !== "thread") ? "$owner:String!,$repo:String!," : "") + declarations + ") {",
    ...(repositoryFields.length ? [
      "  repository(owner:$owner,name:$repo) {",
      repositoryFields.join("\n"),
      "  }"
    ] : []),
    rootFields.join("\n"),
    "  rateLimit { remaining resetAt cost }",
    "}"
  ].join("\n");
}

async function captureCommentReviewRecords(graphql, owner, repo, issues, pullRequests) {
  if (typeof graphql !== "function") throw new TypeError("A GraphQL client is required to capture conversation comments, submitted reviews, and inline review comments.");
  const records = [];
  const pending = [];
  const appendConnection = (parentNumber, source, kind, connection, timestampField) => {
    if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) {
      throw new Error(kind + " connection was incomplete for #" + parentNumber + ".");
    }
    for (const record of connection.nodes) {
      if (kind === "pull_request_review" && !record.submittedAt && record.state === "PENDING") continue;
      records.push(normalizeCommentEvent(record, kind, parentNumber, timestampField));
    }
    if (connection.pageInfo.hasNextPage) {
      if (!connection.pageInfo.endCursor) throw new Error(kind + " pagination omitted its end cursor for #" + parentNumber + ".");
      pending.push({ parentNumber, source, kind, cursor: connection.pageInfo.endCursor, page: 1 });
    }
  };
  const appendThreadComments = (parentNumber, thread) => {
    if (!thread || typeof thread.id !== "string" || !thread.comments ||
        !Array.isArray(thread.comments.nodes) || !thread.comments.pageInfo) {
      throw new Error("Inline review thread was incomplete for PR #" + parentNumber + ".");
    }
    for (const comment of thread.comments.nodes) {
      records.push(normalizeCommentEvent(comment, "pull_request_review_comment", parentNumber, "createdAt"));
    }
    if (thread.comments.pageInfo.hasNextPage) {
      if (!thread.comments.pageInfo.endCursor) throw new Error("Inline review comment pagination omitted its end cursor for PR #" + parentNumber + ".");
      pending.push({
        parentNumber, source: "thread", kind: "pull_request_review_comment",
        threadId: thread.id, cursor: thread.comments.pageInfo.endCursor, page: 1
      });
    }
  };

  for (const issue of issues) {
    appendConnection(issue.number, "issue", "issue_comment", issue.comments, "createdAt");
  }
  for (const pr of pullRequests) {
    appendConnection(pr.number, "pull_request", "pull_request_comment", pr.comments, "createdAt");
    appendConnection(pr.number, "pull_request", "pull_request_review", pr.reviews, "submittedAt");
    const threads = pr.reviewThreads;
    if (!threads || !Array.isArray(threads.nodes) || !threads.pageInfo) {
      throw new Error("Inline review thread connection was incomplete for PR #" + pr.number + ".");
    }
    for (const thread of threads.nodes) appendThreadComments(pr.number, thread);
    if (threads.pageInfo.hasNextPage) {
      if (!threads.pageInfo.endCursor) throw new Error("Inline review thread pagination omitted its end cursor for PR #" + pr.number + ".");
      pending.push({
        parentNumber: pr.number, source: "pull_request", kind: "review_thread_page",
        cursor: threads.pageInfo.endCursor, page: 1
      });
    }
  }

  while (pending.length) {
    const batch = pending.splice(0, 20);
    const variables = batch.some(entry => entry.source !== "thread") ? { owner, repo } : {};
    batch.forEach((entry, index) => {
      variables["cursor" + index] = entry.cursor;
      if (entry.source === "thread") variables["threadId" + index] = entry.threadId;
    });
    const data = await graphql(buildCommentReviewPageQuery(batch), variables);
    const repository = data && data.repository;
    for (let index = 0; index < batch.length; index += 1) {
      const entry = batch[index];
      if (entry.source !== "thread" && !repository) throw new Error("GraphQL comment/review pagination response was incomplete.");
      const page = entry.source === "thread" ? data["page" + index] : repository["page" + index];
      if (entry.kind === "review_thread_page") {
        const connection = page && page.reviewThreads;
        if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) {
          throw new Error("Inline review thread pagination response was incomplete for PR #" + entry.parentNumber + ".");
        }
        for (const thread of connection.nodes) appendThreadComments(entry.parentNumber, thread);
        if (connection.pageInfo.hasNextPage) {
          if (!connection.pageInfo.endCursor) throw new Error("Inline review thread pagination omitted its next cursor for PR #" + entry.parentNumber + ".");
          if (entry.page >= 100) throw new Error("Inline review threads exceeded 100 pages for PR #" + entry.parentNumber + ".");
          pending.push({ ...entry, cursor: connection.pageInfo.endCursor, page: entry.page + 1 });
        }
        continue;
      }
      const connection = entry.source === "thread"
        ? page && page.comments
        : page && page[entry.kind === "pull_request_review" ? "reviews" : "comments"];
      if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) {
        throw new Error(entry.kind + " pagination response was incomplete for #" + entry.parentNumber + ".");
      }
      for (const record of connection.nodes) {
        if (entry.kind === "pull_request_review" && !record.submittedAt && record.state === "PENDING") continue;
        records.push(normalizeCommentEvent(
          record, entry.kind, entry.parentNumber,
          entry.kind === "pull_request_review" ? "submittedAt" : "createdAt"
        ));
      }
      if (connection.pageInfo.hasNextPage) {
        if (!connection.pageInfo.endCursor) throw new Error(entry.kind + " pagination omitted its next cursor for #" + entry.parentNumber + ".");
        if (entry.page >= 100) throw new Error(entry.kind + " exceeded 100 pages for #" + entry.parentNumber + ".");
        pending.push({ ...entry, cursor: connection.pageInfo.endCursor, page: entry.page + 1 });
      }
    }
  }

  records.sort((a, b) => a.parentNumber - b.parentNumber || a.kind.localeCompare(b.kind) || (a.id || 0) - (b.id || 0));
  return records;
}

async function captureRepositorySnapshot({ graphql, rest, owner, repo, evidenceCache: cachedEvidence = null }) {
  if (typeof graphql !== "function") throw new TypeError("A GraphQL client is required.");
  if (!owner || !repo) throw new TypeError("Repository owner and name are required.");
  const cacheState = createEvidenceCache(cachedEvidence, owner + "/" + repo);
  const evidenceCache = cacheState.cache;
  const cacheMetrics = cacheState.metrics;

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
      for (const pr of connection.nodes) {
        const closing = pr && pr.closingIssuesReferences;
        if (!closing || !Array.isArray(closing.nodes) || !closing.pageInfo) {
          throw new Error("GraphQL closing-issue relationship data was incomplete for PR #" + (pr && pr.number) + ".");
        }
        if (closing.pageInfo.hasNextPage) {
          throw new Error("GraphQL closing-issue relationships exceed the bounded page for PR #" + pr.number + "; refusing an incomplete snapshot.");
        }
        const closingNumbers = closing.nodes.map(issue => issue && issue.number);
        if (closingNumbers.some(number => !Number.isInteger(number) || number < 1) ||
            new Set(closingNumbers).size !== closingNumbers.length) {
          throw new Error("GraphQL closing-issue relationships contain invalid or duplicate issue numbers for PR #" + pr.number + ".");
        }
      }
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

  const knownIssueNumbers = new Set(issues.map(issue => issue.number));
  for (const pr of pullRequests) {
    for (const issue of pr.closingIssuesReferences.nodes) {
      if (!knownIssueNumbers.has(issue.number)) {
        throw new Error("GraphQL closing-issue relationship for PR #" + pr.number + " references issue #" + issue.number + " outside the complete repository issue snapshot.");
      }
    }
  }

  const tracked = trackedPullRequestNumbers(issues, pullRequests);
  const eventTracked = eventTrackedPullRequestNumbers(issues, pullRequests);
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

  const commitsByNumber = new Map();
  const mergeCommitsByNumber = new Map();
  const normalizeGraphqlCommit = commit => normalizeCommitRecord({
    sha: commit && commit.oid,
    commit: {
      message: commit && commit.message,
      author: { date: commit && commit.authoredDate },
      committer: { date: commit && commit.committedDate }
    },
    author: { login: commit && commit.author && commit.author.user && commit.author.user.login },
    committer: { login: commit && commit.committer && commit.committer.user && commit.committer.user.login },
    parents: commit && commit.parents && Array.isArray(commit.parents.nodes)
      ? commit.parents.nodes.map(parent => ({ sha: parent.oid }))
      : []
  });
  const eventNumbers = [...eventTracked].sort((a, b) => a - b);
  const pendingEventNumbers = [];
  for (const number of eventNumbers) {
    const pr = pullRequests.find(item => item.number === number);
    const cached = getCommitInventory(evidenceCache, number, pr && pr.headRefOid);
    const mergeCommitExpected = Boolean(pr && pr.mergedAt && pr.mergeCommit && pr.mergeCommit.oid);
    if (cached && (!mergeCommitExpected || cached.mergeCommit)) {
      commitsByNumber.set(number, cached.commits);
      mergeCommitsByNumber.set(number, cached.mergeCommit);
      cacheMetrics.commitHits += 1;
    } else {
      cacheMetrics.commitMisses += 1;
      pendingEventNumbers.push(number);
    }
  }
  for (let offset = 0; offset < pendingEventNumbers.length; offset += 10) {
    let pending = pendingEventNumbers.slice(offset, offset + 10);
    let cursors = new Map(pending.map(number => [number, null]));
    const accumulated = new Map(pending.map(number => [number, []]));
    while (pending.length) {
      const variables = { owner, repo };
      pending.forEach((number, index) => { variables["cursor" + index] = cursors.get(number) || null; });
      const eventData = await graphql(buildEventCommitsQuery(pending), variables);
      const eventRepository = eventData && eventData.repository;
      if (!eventRepository) throw new Error("GraphQL event-commit inventory was incomplete.");
      if (eventData.rateLimit) rateLimits.push(eventData.rateLimit);
      const nextPending = [];
      const nextCursors = new Map();
      pending.forEach((number, index) => {
        const detail = eventRepository["pr" + index];
        if (!detail || detail.number !== number) throw new Error("GraphQL event-commit details missing for PR #" + number + ".");
        const connection = detail.commits;
        if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) throw new Error("GraphQL commit inventory was incomplete for PR #" + number + ".");
        accumulated.get(number).push(...connection.nodes.map(item => normalizeGraphqlCommit(item && item.commit)));
        if (connection.pageInfo.hasNextPage) {
          if (!connection.pageInfo.endCursor) throw new Error("GraphQL commit pagination omitted its end cursor for PR #" + number + ".");
          nextPending.push(number);
          nextCursors.set(number, connection.pageInfo.endCursor);
        } else {
          commitsByNumber.set(number, accumulated.get(number));
        }
        const mergeCommit = detail.mergeCommit;
        const mergeSha = mergeCommit && mergeCommit.oid ? mergeCommit.oid : null;
        if (mergeSha && mergeCommit.message && mergeCommit.committedDate) {
          mergeCommitsByNumber.set(number, normalizeGraphqlCommit(mergeCommit));
        } else {
          mergeCommitsByNumber.set(number, mergeSha ? { sha: mergeSha, unavailable: true, error: "GraphQL merge-commit metadata was incomplete." } : null);
        }
      });
      pending = nextPending;
      cursors = nextCursors;
    }
  }

  for (const number of eventNumbers) {
    const pr = pullRequests.find(item => item.number === number);
    if (!pr || !commitsByNumber.has(number)) continue;
    const mergeCommit = mergeCommitsByNumber.get(number);
    if (pr.mergedAt && pr.mergeCommit && pr.mergeCommit.oid && (!mergeCommit || mergeCommit.unavailable)) continue;
    putCommitInventory(
      evidenceCache, number, pr.headRefOid, commitsByNumber.get(number),
      mergeCommit && !mergeCommit.unavailable ? mergeCommit : null
    );
  }

  const normalizedIssues = issues.map(issue => ({
    number: issue.number,
    title: issue.title,
    state: normalizeState(issue.state),
    body: issue.body || "",
    createdAt: issue.createdAt || null,
    updatedAt: issue.updatedAt || null,
    authorLogin: issue.author && issue.author.login ? issue.author.login : null
  })).sort((a, b) => a.number - b.number);

  const comments = await captureCommentReviewRecords(graphql, owner, repo, issues, pullRequests);
  const capturedWorkflowRuns = await captureWorkflowRuns(graphql, owner, repo, normalizedIssues, pullRequests, commitsByNumber, mergeCommitsByNumber, rest, rateLimits, evidenceCache, cacheMetrics);
  const runLookupSnapshot = {
    issues: normalizedIssues,
    pullRequests: pullRequests.map(pr => ({ number: pr.number, headSha: pr.headRefOid, body: pr.body || "" })),
    comments,
    workflowRuns: capturedWorkflowRuns
  };
  await enrichWorkflowRunEvidence(runLookupSnapshot, rest, owner, repo, { maxLookups: 100 });
  const workflowRuns = runLookupSnapshot.workflowRuns;
  const workflowRunLookup = runLookupSnapshot.workflowRunLookup;
  const normalizedPullRequests = pullRequests.map(pr => {
    const details = detailsByNumber.get(pr.number);
    return {
      number: pr.number,
      title: pr.title,
      state: normalizeState(pr.state),
      body: pr.body || "",
      createdAt: pr.createdAt || null,
      updatedAt: pr.updatedAt || null,
      authorLogin: pr.author && pr.author.login ? pr.author.login : null,
      draft: pr.isDraft === true,
      mergeable: pr.mergeable === "MERGEABLE",
      headRef: pr.headRefName,
      headSha: pr.headRefOid,
      headRepo: pr.headRepository && pr.headRepository.nameWithOwner ? pr.headRepository.nameWithOwner : null,
      baseRef: pr.baseRefName,
      baseSha: pr.baseRefOid,
      mergedAt: pr.mergedAt || null,
      mergeCommitSha: pr.mergeCommit && pr.mergeCommit.oid ? pr.mergeCommit.oid : null,
      closingIssueNumbers: pr.closingIssuesReferences.nodes.map(issue => issue.number).sort((a, b) => a - b),
      eventTracked: eventTracked.has(pr.number),
      mergeCommit: mergeCommitsByNumber.has(pr.number) ? mergeCommitsByNumber.get(pr.number) : null,
      commits: commitsByNumber.get(pr.number) || [],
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
    comments,
    workflowRuns,
    workflowRunLookup,
    evidenceCache,
    cacheMetrics,
    rateLimit: summarizeRateLimits(rateLimits),
    trackedPullRequestNumbers: [...tracked].sort((a, b) => a - b),
    eventTrackedPullRequestNumbers: [...eventTracked].sort((a, b) => a - b)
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
    const supersededByPrNumbers = scanIssueReferences(body, "superseded by");
    const linkedIssueNumbers = [...new Set([...(pr.closingIssueNumbers || []), ...scanIssueReferences(body).filter(number => validIssueNumbers.has(number))])].sort((a, b) => a - b);
    return {
      number: pr.number,
      state: pr.state,
      mergedAt: pr.mergedAt,
      headRef: pr.headRef,
      headSha: pr.headSha,
      headRepo: pr.headRepo,
      closingIssueNumbers: Array.isArray(pr.closingIssueNumbers) ? pr.closingIssueNumbers : [],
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
  buildEventCommitsQuery,
  parseTaskMetadata,
  trackedPullRequestNumbers,
  captureRepositorySnapshot,
  buildTaskGraphSnapshot,
  buildBranchLifecycleSnapshot,
  normalizeCommitRecord,
  listPullRequestCommits,
  listAllCommentPages,
  normalizeCommentEvent,
  buildCommentReviewPageQuery,
  captureCommentReviewRecords,
  captureWorkflowRuns
};
