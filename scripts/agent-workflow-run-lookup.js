"use strict";

const { parseEventMetadata } = require("./agent-event-metadata");
let parseTypedEventEnvelope = null;
try {
  ({ parseTypedEventEnvelope } = require("./agent-event-metadata.v2"));
} catch {}
const {
  extractTopLevelMarkedBlock,
  extractMarkedContent,
  extractFencedCode,
  isHexSha
} = require("./structured-text");

const TASK_START = "<!-- agent-task:v1 -->";
const TASK_END = "<!-- /agent-task:v1 -->";
const EVENT_V1_START = "<!-- agent-event:v1 -->";
const EVENT_V1_END = "<!-- /agent-event:v1 -->";
const EVENT_V2_START = "<!-- agent-event:v2 -->";
const EVENT_V2_END = "<!-- /agent-event:v2 -->";
const MAX_EXACT_LOOKUPS = 100;

function parseTaskMetadata(body) {
  try {
    const block = extractTopLevelMarkedBlock(body, TASK_START, TASK_END);
    if (!block) return null;
    const fenced = extractFencedCode(extractMarkedContent(block, TASK_START, TASK_END), "json");
    return fenced.ok ? JSON.parse(fenced.content) : null;
  } catch {
    return null;
  }
}

function sourceEvents(body, sourceType, sourceNumber) {
  if (typeof body !== "string") return [];
  const typedBlock = extractTopLevelMarkedBlock(body, EVENT_V2_START, EVENT_V2_END);
  const legacyBlock = extractTopLevelMarkedBlock(body, EVENT_V1_START, EVENT_V1_END);
  if (typedBlock && legacyBlock) throw new Error("mixed v1 and v2 event metadata is not allowed");
  if (typedBlock) {
    if (typeof parseTypedEventEnvelope !== "function") {
      throw new Error("typed event v2 parser is required for v2 source evidence");
    }
    const envelope = parseTypedEventEnvelope(body);
    const sourceId = sourceType + ":" + sourceNumber;
    return envelope.events.filter(event =>
      event.sourceType === sourceType && event.sourceId === sourceId
    );
  }
  if (legacyBlock) return [parseEventMetadata(body)];
  return [];
}

function collectReferences(snapshot) {
  const references = new Map();
  const sourceErrors = [];
  const pullRequests = new Map((snapshot.pullRequests || []).map(pr => [pr.number, pr]));
  const readSourceEvents = (body, sourceType, sourceNumber) => {
    try {
      return sourceEvents(body, sourceType, sourceNumber);
    } catch (error) {
      const message = String(error && error.message || error);
      // A missing typed-v2 parser is a deployment/configuration defect; do not
      // silently downgrade typed evidence to legacy parsing.
      if (message.includes("typed event v2 parser is required")) throw error;
      sourceErrors.push({ sourceType, sourceNumber, error: message });
      return [];
    }
  };

  function add(runIdValue, metadata = {}) {
    const runId = Number(runIdValue);
    if (!Number.isSafeInteger(runId) || runId < 1) return;
    let reference = references.get(runId);
    if (!reference) {
      reference = {
        runId,
        headSha: null,
        workflowName: null,
        pullRequestNumbers: new Set(),
        conflicts: new Set()
      };
      references.set(runId, reference);
    }
    if (metadata.headSha) {
      if (reference.headSha && reference.headSha !== metadata.headSha) {
        reference.conflicts.add("conflicting source head SHAs");
      } else {
        reference.headSha = metadata.headSha;
      }
    }
    if (metadata.workflowName) {
      if (reference.workflowName && reference.workflowName !== metadata.workflowName) {
        reference.conflicts.add("conflicting source workflow names");
      } else {
        reference.workflowName = metadata.workflowName;
      }
    }
    if (Number.isInteger(metadata.pullRequestNumber)) {
      reference.pullRequestNumbers.add(metadata.pullRequestNumber);
    }
  }

  for (const issue of snapshot.issues || []) {
    const task = parseTaskMetadata(issue.body);
    const integration = task && task.integration;
    const integratedPr = integration && pullRequests.get(integration.pullRequest);
    for (const check of integration && Array.isArray(integration.checks) ? integration.checks : []) {
      add(check.runId, {
        headSha: check.headSha || (integratedPr && integratedPr.headSha),
        workflowName: check.workflowName,
        pullRequestNumber: integratedPr && integratedPr.number
      });
    }
    for (const event of readSourceEvents(issue.body, "issue", issue.number)) {
      if (event.runId !== null) add(event.runId);
    }
  }

  for (const pr of snapshot.pullRequests || []) {
    for (const event of readSourceEvents(pr.body, "pull_request", pr.number)) {
      if (event.runId !== null) {
        add(event.runId, { headSha: pr.headSha, pullRequestNumber: pr.number });
      }
    }
  }

  const issueNumbers = new Set((snapshot.issues || []).map(issue => issue.number));
  for (const comment of snapshot.comments || []) {
    const parentNumber = Number(comment.parentNumber);
    if (!Number.isSafeInteger(parentNumber) || parentNumber < 1) continue;
    const parentIsIssue = issueNumbers.has(parentNumber);
    const parentPr = parentIsIssue ? null : pullRequests.get(parentNumber);
    const sourceType = parentIsIssue ? "issue" : "pull_request";
    for (const event of readSourceEvents(comment.body, sourceType, parentNumber)) {
      if (event.runId !== null) {
        // issue_comment workflows run from the repository's default branch,
        // not the PR head. Keep the parent PR association as optional evidence,
        // but do not assert its head SHA against the workflow run.
        add(event.runId, {
          pullRequestNumber: parentPr && parentPr.number
        });
      }
    }
  }

  const result = [...references.values()]
    .map(reference => ({
      ...reference,
      pullRequestNumbers: [...reference.pullRequestNumbers],
      conflicts: [...reference.conflicts]
    }))
    .sort((left, right) => left.runId - right.runId);
  result.sourceErrors = sourceErrors;
  return result;
}

function normalizeWorkflowRun(record, reference) {
  if (!record || Number(record.id) !== reference.runId) {
    throw new Error("exact workflow-run response did not match requested run ID");
  }
  const headSha = record.head_sha || null;
  if (!isHexSha(headSha)) throw new Error("exact workflow-run response has no valid head SHA");
  if (reference.headSha && reference.headSha !== headSha) {
    throw new Error("exact workflow-run response head SHA did not match source evidence");
  }
  if (reference.workflowName && record.name !== reference.workflowName) {
    throw new Error("exact workflow-run workflow name did not match source evidence");
  }
  const pullRequests = Array.isArray(record.pull_requests)
    ? record.pull_requests.map(item => item.number).filter(Number.isInteger)
    : [];
  if (pullRequests.length) {
    for (const number of reference.pullRequestNumbers) {
      if (!pullRequests.includes(number)) {
        throw new Error("exact workflow-run response was not linked to expected PR #" + number);
      }
    }
  }
  return {
    id: reference.runId,
    name: record.name || null,
    event: record.event || null,
    headSha,
    status: record.status || null,
    conclusion: record.conclusion || null,
    createdAt: record.created_at || null,
    updatedAt: record.updated_at || null,
    runAttempt: Number.isInteger(record.run_attempt) ? record.run_attempt : null,
    attempts: [],
    workflowId: Number.isInteger(record.workflow_id) ? record.workflow_id : null,
    actorLogin: record.actor && record.actor.login || null,
    triggeringActorLogin: record.triggering_actor && record.triggering_actor.login || null,
    pullRequests
  };
}

async function enrichWorkflowRunEvidence(snapshot, rest, owner, repo, options = {}) {
  if (!snapshot || typeof snapshot !== "object") throw new TypeError("snapshot is required");
  const maxLookups = options.maxLookups === undefined ? MAX_EXACT_LOOKUPS : options.maxLookups;
  if (!Number.isInteger(maxLookups) || maxLookups < 1 || maxLookups > MAX_EXACT_LOOKUPS) {
    throw new RangeError("maxLookups must be between 1 and " + MAX_EXACT_LOOKUPS);
  }

  const references = collectReferences(snapshot);
  const runs = new Map((snapshot.workflowRuns || [])
    .filter(run => run && Number.isInteger(run.id))
    .map(run => [run.id, run]));
  const missing = references.filter(reference =>
    !runs.has(reference.runId) || runs.get(reference.runId).unavailable
  );
  if (missing.length && typeof (rest && rest.actions && rest.actions.getWorkflowRun) !== "function") {
    throw new TypeError("Actions REST getWorkflowRun is required when source references are missing");
  }

  const errors = [];
  let lookedUp = 0;
  let capped = 0;
  for (const reference of missing) {
    if (reference.conflicts.length) {
      const error = reference.conflicts.join("; ");
      runs.set(reference.runId, { id: reference.runId, unavailable: true, error });
      errors.push({ runId: reference.runId, error });
      continue;
    }
    if (lookedUp >= maxLookups) {
      const error = "exact workflow-run lookup cap of " + maxLookups + " reached";
      runs.set(reference.runId, { id: reference.runId, unavailable: true, error });
      errors.push({ runId: reference.runId, error });
      capped++;
      continue;
    }
    lookedUp++;
    try {
      const response = await rest.actions.getWorkflowRun({
        owner,
        repo,
        run_id: reference.runId
      });
      runs.set(reference.runId, normalizeWorkflowRun(response && response.data, reference));
    } catch (error) {
      const message = String(error && error.message || error);
      runs.set(reference.runId, { id: reference.runId, unavailable: true, error: message });
      errors.push({ runId: reference.runId, error: message });
    }
  }

  snapshot.workflowRuns = [...runs.values()].sort((left, right) => left.id - right.id);
  snapshot.workflowRunLookup = {
    requested: missing.length,
    lookedUp,
    capped,
    errors,
    sourceErrors: references.sourceErrors || []
  };
  return snapshot;
}

module.exports = {
  MAX_EXACT_LOOKUPS,
  collectReferences,
  enrichWorkflowRunEvidence
};
