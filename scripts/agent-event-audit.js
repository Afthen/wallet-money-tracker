"use strict";

const fs = require("node:fs");
const {
  parseEventMetadata,
  validateEventMetadata,
  validateUtcTimestamp
} = require("./agent-event-metadata");
const { extractTopLevelMarkedBlock, extractMarkedContent, extractFencedCode, parseKnownTrailers, isDecimalInteger } = require("./structured-text");
const { parseTypedEventEnvelope, selectTypedEventMetadata } = require("./agent-event-metadata.v2");

const AUTHORED_MARKER = "<!-- authored-by:assistant -->";
const EVENT_START = "<!-- agent-event:v1 -->";
const EVENT_END = "<!-- /agent-event:v1 -->";
const EVENT_V2_START = "<!-- agent-event:v2 -->";
const EVENT_V2_END = "<!-- /agent-event:v2 -->";
const EFFECTIVE_PR_NUMBER = 380;
const TRAILER_EFFECTIVE_PR_NUMBER = 437;
const REQUIRED_COMMIT_TRAILERS = ["Task-Id", "Execution-Id", "Event-Id"];
const KNOWN_COMMIT_TRAILERS = new Set([...REQUIRED_COMMIT_TRAILERS, "Occurred-At", "Run-Id", "Run-Reference", "Recorded-At", "Agent-Id"]);

function extractTopLevelEventBlock(body) {
  try { return extractTopLevelMarkedBlock(body, EVENT_START, EVENT_END); }
  catch { throw new Error("event metadata markers are missing, incomplete, or duplicated."); }
}

function isAssistantAuthored(record) {
  const body = typeof record.body === "string" ? record.body : "";
  if (body.includes(AUTHORED_MARKER)) return true;
  try {
    return extractTopLevelEventBlock(body) !== null ||
      extractTopLevelMarkedBlock(body, EVENT_V2_START, EVENT_V2_END) !== null;
  } catch { return true; }
}

function parseCommitTrailers(message) {
  return parseKnownTrailers(message, KNOWN_COMMIT_TRAILERS);
}

function sameEventMetadata(left, right) {
  return !!left && !!right &&
    left.taskId === right.taskId &&
    left.executionId === right.executionId &&
    left.eventId === right.eventId &&
    (left.runId ?? null) === (right.runId ?? null) &&
    JSON.stringify(left.runCorrelation ?? null) === JSON.stringify(right.runCorrelation ?? null) &&
    (left.recordedAt ?? null) === (right.recordedAt ?? null);
}
function sameEventIdentity(left, right) {
  return !!left && !!right &&
    left.taskId === right.taskId &&
    left.executionId === right.executionId &&
    left.eventId === right.eventId &&
    (left.runId ?? null) === (right.runId ?? null) &&
    JSON.stringify(left.runCorrelation ?? null) === JSON.stringify(right.runCorrelation ?? null);
}

function registerEventId(metadata, source, seenEventIds, errors, expectedMirrorSource = null, samePrCommitScope = null) {
  const prior = seenEventIds.get(metadata.eventId);
  if (prior) {
    const exactSamePrMirror = expectedMirrorSource !== null &&
      prior.source === expectedMirrorSource &&
      sameEventIdentity(prior.metadata, metadata);
    const exactSameExecutionCommit = samePrCommitScope !== null &&
      prior.commitScope === samePrCommitScope &&
      sameEventMetadata(prior.metadata, metadata);
    if (!exactSamePrMirror && !exactSameExecutionCommit) {
      errors.push(source + " duplicates eventId " + metadata.eventId + " already used by " + prior.source);
    }
  } else {
    seenEventIds.set(metadata.eventId, { source, metadata, commitScope: samePrCommitScope });
  }
}

function validateEventBody(record, source, effectiveAt, seenEventIds, errors, required, timestampLabel = "createdAt", sourceType = null, sourceNumber = null) {
  const body = typeof record.body === "string" ? record.body : "";
  let eventBlock, typedBlock;
  try {
    eventBlock = extractTopLevelEventBlock(body);
    typedBlock = extractTopLevelMarkedBlock(body, EVENT_V2_START, EVENT_V2_END);
  } catch (error) {
    errors.push(source + " has invalid event metadata: " + error.message);
    return null;
  }
  if (eventBlock !== null && typedBlock !== null) {
    errors.push(source + " has invalid event metadata: mixed v1 and v2 event envelopes are not allowed");
    return null;
  }
  let metadata;
  if (typedBlock !== null) {
    try {
      const envelope = parseTypedEventEnvelope(body);
      metadata = selectTypedEventMetadata(envelope, sourceType, sourceNumber);
    } catch (error) {
      errors.push(source + " has invalid typed event metadata: " + error.message);
      return null;
    }
  } else {
    if (eventBlock === null) {
      if (required) errors.push(source + " is assistant-authored after M-11 activation but has no agent-event:v1 block or agent-event:v2 block");
      return null;
    }
    try {
      metadata = parseEventMetadata(eventBlock);
    } catch (error) {
      errors.push(source + " has invalid event metadata: " + error.message);
      return null;
    }
  }
  if (!Object.hasOwn(metadata, "runId")) errors.push(source + " event metadata must include runId (null when not applicable)");
  const sourceTimestamp = record[timestampLabel];
  if (!sourceTimestamp) errors.push(source + " is missing its source-native " + timestampLabel + " timestamp");
  else {
    try {
      validateUtcTimestamp(sourceTimestamp, source + " " + timestampLabel);
      if (metadata.occurredAt !== undefined && Date.parse(metadata.occurredAt) !== Date.parse(sourceTimestamp)) {
        errors.push(source + " occurredAt does not match its source-native " + timestampLabel + " timestamp");
      }
    } catch (error) {
      errors.push(source + " has an invalid source-native timestamp: " + error.message);
    }
  }
  if (metadata.recordedAt && sourceTimestamp && Date.parse(metadata.recordedAt) < Date.parse(sourceTimestamp)) {
    errors.push(source + " recordedAt precedes its source-native event timestamp");
  }
  if (metadata.recordedAt && metadata.occurredAt && Date.parse(metadata.recordedAt) < Date.parse(metadata.occurredAt)) {
    errors.push(source + " recordedAt precedes occurredAt");
  }
  registerEventId(metadata, source, seenEventIds, errors);
  return metadata;
}

function validateCommitMetadata(commit, source, seenEventIds, errors, required, expectedMirrorSource = null, samePrCommitScope = null, sourceCommitRemediation = null, expectedEventMetadata = null) {
  if (!commit || commit.unavailable) {
    if (required) errors.push(source + " is missing its source-native merge commit record");
    return null;
  }
  const parsed = parseCommitTrailers(commit.message);
  if (parsed.values["Agent-Id"] !== undefined) errors.push(source + " contains a forbidden Agent-Id trailer");
  if (parsed.duplicates.length) errors.push(source + " contains duplicate commit trailers: " + parsed.duplicates.join(", "));
  let metadata;
  const hasAnyIdentityTrailer = REQUIRED_COMMIT_TRAILERS.some(name => parsed.values[name] !== undefined);
  const hasCompleteIdentityTrailers = REQUIRED_COMMIT_TRAILERS.every(name => !!parsed.values[name]);
  if (!hasCompleteIdentityTrailers) {
    if (hasAnyIdentityTrailer) {
      const missing = REQUIRED_COMMIT_TRAILERS.filter(name => !parsed.values[name]);
      errors.push(source + " has incomplete commit trailers; missing " + missing.join(", "));
      return null;
    }
    let embedded = null;
    if (expectedEventMetadata && typeof commit.message === "string") {
      try {
        const block = extractTopLevelMarkedBlock(commit.message, "<!-- agent-event:v1 -->", "<!-- /agent-event:v1 -->");
        if (block !== null) {
          const marked = extractMarkedContent(block, "<!-- agent-event:v1 -->", "<!-- /agent-event:v1 -->");
          const fenced = extractFencedCode(marked, "json");
          if (!fenced.ok) errors.push(source + " has an invalid embedded source-native event envelope: " + fenced.reason);
          else embedded = JSON.parse(fenced.content);
        }
      } catch (error) {
        errors.push(source + " has an invalid embedded source-native event envelope: " + error.message);
      }
    }
    if (!embedded) {
      if (required) errors.push(source + " is missing required task/execution/event commit trailers or an exact embedded PR event envelope");
      return null;
    }
    if (!sameEventMetadata(embedded, expectedEventMetadata) || embedded.occurredAt !== expectedEventMetadata.occurredAt) {
      errors.push(source + " embedded PR event envelope does not exactly mirror its source-native PR event record");
    }
    metadata = embedded;
  } else {
    const values = parsed.values;
    metadata = {
      taskId: values["Task-Id"],
      executionId: values["Execution-Id"],
      eventId: values["Event-Id"],
      schemaVersion: values["Run-Reference"] ? 3 : (values["Occurred-At"] || values["Recorded-At"] ? 2 : 3),
      ...(values["Occurred-At"] ? { occurredAt: values["Occurred-At"] } : {}),
      runId: values["Run-Id"] || null,
      ...(values["Run-Reference"] ? { runCorrelation: (() => { const match = values["Run-Reference"].match(/^([A-Za-z0-9_.-]+[/][A-Za-z0-9_.-]+)#([1-9][0-9]*)$/); return match ? { repository: match[1], runId: match[2] } : { invalidReference: values["Run-Reference"] }; })() } : {})
    };
    if (values["Recorded-At"]) metadata.recordedAt = values["Recorded-At"];
  }
  if (sourceCommitRemediation) {
    if (!sameEventMetadata(metadata, sourceCommitRemediation.originalEventMetadata)) {
      errors.push(source + " source-commit remediation original metadata does not exactly match its immutable commit trailers");
    }
    if (!sameEventIdentityExceptOccurredAt(sourceCommitRemediation.originalEventMetadata, sourceCommitRemediation.correctedEventMetadata)) {
      errors.push(source + " source-commit remediation changes event identity fields other than Occurred-At");
    }
    if (sourceCommitRemediation.correctedEventMetadata.occurredAt !== commit.committedAt) {
      errors.push(source + " source-commit remediation Occurred-At does not equal the source-native committer timestamp");
    }
    metadata = sourceCommitRemediation.correctedEventMetadata;
  }
  try {
    validateEventMetadata(metadata);
  } catch (error) {
    errors.push(source + " has invalid commit event metadata: " + error.message);
    return null;
  }
  delete metadata.schemaVersion;
  if (!commit.committedAt) errors.push(source + " is missing its source-native committer timestamp");
  else {
    try {
      validateUtcTimestamp(commit.committedAt, source + " committedAt");
      if (metadata.occurredAt && Date.parse(metadata.occurredAt) > Date.parse(commit.committedAt)) {
        errors.push(source + " trailer Occurred-At is later than the source-native commit timestamp");
      }
      if (metadata.recordedAt && metadata.occurredAt && Date.parse(metadata.recordedAt) < Date.parse(metadata.occurredAt)) {
        errors.push(source + " trailer Recorded-At precedes Occurred-At");
      }
      if (metadata.recordedAt && Date.parse(metadata.recordedAt) > Date.parse(commit.committedAt)) {
        errors.push(source + " trailer Recorded-At is later than the source-native commit timestamp");
      }
    } catch (error) {
      errors.push(source + " has an invalid source-native commit timestamp: " + error.message);
    }
  }
  registerEventId(metadata, source, seenEventIds, errors, expectedMirrorSource, samePrCommitScope);
  return metadata;
}

function validateWorkflowEvidence(snapshot, errors) {
  const runs = new Map();
  for (const run of Array.isArray(snapshot.workflowRuns) ? snapshot.workflowRuns : []) {
    if (!run || !Number.isInteger(run.id) || run.id < 1) {
      errors.push("workflow snapshot contains an invalid run ID");
      continue;
    }
    if (runs.has(run.id)) errors.push("workflow snapshot duplicates run ID " + run.id);
    else runs.set(run.id, run);
    if (run.unavailable && !run.legacy) errors.push("workflow run #" + run.id + " could not be fetched: " + (run.error || "unknown error"));
  }
  const pullRequests = new Map((snapshot.pullRequests || []).map(pr => [pr.number, pr]));
  let checked = 0;
  for (const issue of snapshot.issues || []) {
    const body = typeof issue.body === "string" ? issue.body : "";
    let taskBlock;
    try { taskBlock = extractTopLevelMarkedBlock(body, "<!-- agent-task:v1 -->", "<!-- /agent-task:v1 -->"); }
    catch { continue; }
    if (taskBlock === null) continue;
    const markedContent = extractMarkedContent(taskBlock, "<!-- agent-task:v1 -->", "<!-- /agent-task:v1 -->");
    if (markedContent === null) continue;
    const fenced = extractFencedCode(markedContent, "json");
    if (!fenced.ok) continue;
    let task;
    try { task = JSON.parse(fenced.content); } catch { continue; }
    const integration = task && task.integration;
    if (!integration || !Array.isArray(integration.checks)) continue;
    const pr = pullRequests.get(integration.pullRequest);
    for (const check of integration.checks) {
      checked += 1;
      if (!check || !Number.isInteger(check.runId) || check.runId < 1) {
        errors.push("issue #" + issue.number + " has check evidence without a valid external runId");
        continue;
      }
      const run = runs.get(check.runId);
      if (!run || (run.unavailable && !run.legacy)) {
        errors.push("issue #" + issue.number + " check " + String(check.name) + " references missing workflow run #" + check.runId);
        continue;
      }
      if (run.legacy) continue;
      if (check.runAttempt !== undefined && (!Number.isInteger(check.runAttempt) || check.runAttempt < 1)) {
        errors.push("issue #" + issue.number + " check " + check.name + " has an invalid runAttempt");
        continue;
      }
      const attempt = check.runAttempt === undefined ? run : (run.attempts || []).find(item => item.runAttempt === check.runAttempt);
      if (!attempt) {
        errors.push("issue #" + issue.number + " check " + check.name + " run #" + check.runId + " is missing exact attempt #" + check.runAttempt);
        continue;
      }
      if (attempt.headSha !== check.headSha) errors.push("issue #" + issue.number + " check " + check.name + " run #" + check.runId + " has a different head SHA");
      const expectedConclusion = check.conclusion === "pending" ? null : check.conclusion;
      if (attempt.conclusion !== expectedConclusion) errors.push("issue #" + issue.number + " check " + check.name + " run #" + check.runId + " has a different conclusion");
      if (check.workflowName && attempt.name !== check.workflowName) errors.push("issue #" + issue.number + " check " + check.name + " run #" + check.runId + " has a different workflow name");
      if (check.conclusion === "pending") {
        if (attempt.status === "completed") errors.push("issue #" + issue.number + " marks completed workflow run #" + check.runId + " as pending");
      } else if (attempt.status !== "completed") {
        errors.push("issue #" + issue.number + " records non-pending workflow run #" + check.runId + " before completion");
      }
      if (!attempt.createdAt) errors.push("workflow run #" + check.runId + " is missing its source-native createdAt timestamp");
      else {
        try {
          validateUtcTimestamp(attempt.createdAt, "workflow run createdAt");
          if (pr && pr.createdAt && Date.parse(attempt.createdAt) < Date.parse(pr.createdAt)) {
            errors.push("workflow run #" + check.runId + " predates its associated PR #" + pr.number);
          }
        } catch (error) {
          errors.push("workflow run #" + check.runId + " has an invalid timestamp: " + error.message);
        }
      }
      if (pr && Array.isArray(attempt.pullRequests) && attempt.pullRequests.length && !attempt.pullRequests.includes(pr.number)) {
        errors.push("issue #" + issue.number + " check " + check.name + " run #" + check.runId + " is not linked to PR #" + pr.number);
      }
    }
  }
  return { checked, runs: runs.size, runMap: runs };
}


const REMEDIATION_CUTOFF = "2026-12-16T07:47:56Z";
const HISTORICAL_REMEDIATION_ALLOWLIST = new Map([
  [445, "78f2a6ddb90bd39b6008700270d13fb6b76cc226bd028dcb743f1516d209a87c"],
  [454, "c9109498b324d8028cd1785c03bee93e0ab3dd04ba9b54ba584b3483bc42a5a4"],
  [457, "5650f7af469d969ac58a0bded55dda0778833bd4486bef3c653fa02cad771380"],
  [460, "9b243499c3ee97217f91d185082a559ee67b1a3e69a87c09d936c698d4ed4c01"],
  [461, "9044f62839870ba21ddb3fe655cf869d3b6726b5017ee9cbb3a7aace3af02bb0"],
  [477, "f0f949967a3ac277863899a80e349cadb2fb368726eeee4bf7cdfff0be1f9dca"],
  [491, "41e83c8887d65aef82a5d5eeec9845d0505ce9276c5e5d747872b031e5359527"],
  [524, "f5a41899431d994d9129f9b24d94820cb1954bc841aa5e51e5d67354176492bc"]
]);
const POST_MIGRATION_REMEDIATION_ALLOWLIST = new Map([
  [592, "98c4897509bbbdc7845784bcd5d9cca80286717c065593a2697cdebfd052bfff"],
  [528, "1f1c9c9e165535cbe89be486257e28c866c389a6cb8acb781372fc9d1aaad0f2"],
  [501, "899fd4fd4f6a295c511f0ff2a0f478080f91c295c70b24689d0681d2f35e1b11"],
  [648, "f3510aafaa53e333167adddbbf949305e9fce2c3d7d4325559c362e4a4a3b973"],
  [649, "881e86421938ab02d0a4bedf7b5cbc4c926a36b8efd259f2365236bbab5c88e2"],
  [650, "ea6f4d6cd35d4fc82b0dfa95f3ddafddd3b2b97cdbc439afe8cef92a3228c9ec"],
  [652, "d93369eebc0d9168409318dbcd445bc2f6b87c7d5b26b23c4dead365438300a3"],
  [661, "8aaf9a10e263ec373e047cafa69ec9e5ed52a59403287157577f19ee755f9a06"],
  [655, "9b17448a4e7cb72547efa98ac5f82b8868aee9ba1912a12c84af92108222253b"],
  [683, "6f466ec21ebe75e1b5e28ccf0a4b8c33b92e9deb045dc93578998df772a1deaf"],
  [684, "f287a8a7c686741f70fc6c99da2ebefabcb60d15e340de344dd273334b8d8617"],
  [688, "1732981a1dcb4e0e9d5bca16a15726812e5405edd3738ba5bcef48ec6b4c752e"],
  [702, "2cd37f5762affcc941ae86a81cba5d5aff8464b1d3741c5b2284383381d274fd"],
  [738, "23b59ca908eef2cfa521af4aa7dd46e7209c1d7ce5b1a84a0f79c1b38ff7c12b"],
  [719, "1a7bcfa5d9ece76a5604350fc4f03fa8711cbb3b9ac9c8dc3460dd2bba826806"],
  [721, "8ed9de41487210e6e19de8bb17154609324106cbe116cb2229bc84cb6edf7a0e"],
  [761, "2ace0f14e9cbf70a32956db433a86cfc7226dd078fd642761281cb0df4e639b0"],
  [757, "4f41379224de4dae1ff9bd9ef53074f306c3089c64664a538e78761206777526"],
  [782, "21b5a7a5e223a43d92608eefdcdd1100ee00d8ed789589c3a420a6109c880437"],
  [784, "38b4f685bc8e4ce332db760fc36834b17e1ad098c531abaad71edecf1ffcbb0c"],
  [788, "47804834cf4897342eb7f495e57e2b6d3ccb710f89c2e1831ed6a4961011cafe"],
  [791, "776139a987e8e424ace9447ac5c4e3f05a65950950504db4130bcccd31f3e409"],
  [793, "f066c8f0868909c741a93e25bb89a96ddd7bb42b998d5820b523bc37d65aa80f"],
  [796, "52cd1616939ad13c64a8f34e0f3b4aa0a83152254d7b561b06922dbcd2852900"],
  [797, "d95843e3deb2898ebad192847aeb9e6e20b927b0eb06b95250e1c43fb9c177c1"],
  [799, "3e87b85e4732ff6efdf4344f064e26456193870ca47803efd01926a9b3865543"],
  [801, "4032c388674b91bb60a1f7e7473295a2d0ef06a05672bc4b5e76d8206f1ee668"]
]);
const SOURCE_COMMIT_REMEDIATION_CUTOFF = "2026-12-16T02:00:37Z";
const SOURCE_COMMIT_REMEDIATION_ALLOWLIST = new Map([
  [481, new Map([
    ["d4d99e081402d5f0bac7af489eebce48a0d92a089a389c85827a33b9d92d7d0e", "2026-12-16T02:00:34Z"],
    ["7eb5306cdcc62c47ee87d1680d96f5311d0a05f4c149c64e6cefea6b2a550799", "2026-12-16T02:00:37Z"]
  ])]
]);
const PR513_SOURCE_COMMIT_REMEDIATION_CUTOFF = "2026-12-16T05:11:48Z";
const PR513_SOURCE_COMMIT_REMEDIATION_ALLOWLIST = new Map([
  [513, new Map([
    ["cec75b2822dacc03387cb09573d03f3dc4813884e223bc1c2c6061d563f8ca64", "2026-12-16T05:11:48Z"]
  ])]
]);
function isValidCommitSha(value) {
  if (typeof value !== "string" || (value.length !== 40 && value.length !== 64)) return false;
  for (const character of value) if (!((character >= "0" && character <= "9") || (character >= "a" && character <= "f"))) return false;
  return true;
}
function sameRemediationMetadata(left, right) {
  return !!left && !!right && left.taskId === right.taskId && left.executionId === right.executionId &&
    left.eventId === right.eventId &&
    (left.runId ?? null) === (right.runId ?? null) && (left.recordedAt ?? null) === (right.recordedAt ?? null);
}
function parseRemediationManifest(manifest, errors) {
  const records = new Map();
  if (manifest === null || manifest === undefined) return records;
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || manifest.schemaVersion !== 1 ||
      manifest.authorization !== "owner-directed-history-preserving-remediation" || !Array.isArray(manifest.remediations)) {
    errors.push("commit-trailer remediation manifest is malformed or lacks owner-directed authorization"); return records;
  }
  try { validateUtcTimestamp(manifest.cutoffAt, "remediation cutoffAt"); }
  catch (error) { errors.push(error.message); return records; }
  if (manifest.cutoffAt !== REMEDIATION_CUTOFF) {
    errors.push("commit-trailer remediation cutoff differs from the code-enforced historical cutoff");
  }
  const seenShas = new Set();
  for (const record of manifest.remediations) {
    if (!record || typeof record !== "object" || Array.isArray(record) || !Number.isInteger(record.pullRequest) ||
        record.pullRequest < 1 || !isValidCommitSha(record.mergeCommitSha) ||
        typeof record.reason !== "string" || !record.reason.trim() || record.source !== "pull-request-event-record" ||
        !record.eventMetadata || typeof record.eventMetadata !== "object" || Array.isArray(record.eventMetadata)) {
      errors.push("commit-trailer remediation contains a malformed record"); continue;
    }
    if (!HISTORICAL_REMEDIATION_ALLOWLIST.has(record.pullRequest) ||
        HISTORICAL_REMEDIATION_ALLOWLIST.get(record.pullRequest) !== record.mergeCommitSha) {
      errors.push("commit-trailer remediation is not allowlisted for this exact historical PR and merge SHA"); continue;
    }
    if (records.has(record.pullRequest)) { errors.push("commit-trailer remediation duplicates PR #" + record.pullRequest); continue; }
    if (seenShas.has(record.mergeCommitSha)) { errors.push("commit-trailer remediation duplicates merge commit " + record.mergeCommitSha); continue; }
    try { validateEventMetadata(record.eventMetadata, { requireRunIdField: true }); }
    catch (error) { errors.push("PR #" + record.pullRequest + " remediation event metadata is invalid: " + error.message); continue; }
    if (Date.parse(record.eventMetadata.occurredAt) > Date.parse(manifest.cutoffAt)) {
      errors.push("PR #" + record.pullRequest + " remediation event occurs after the fixed remediation cutoff"); continue;
    }
    records.set(record.pullRequest, { ...record, cutoffAt: manifest.cutoffAt }); seenShas.add(record.mergeCommitSha);
  }
  if (Object.hasOwn(manifest, "postMigrationRemediationCutoffAt")) {
    errors.push("post-migration remediation must not duplicate source-native merge timestamps with a manual cutoff");
  }
  if (Object.hasOwn(manifest, "postMigrationRemediations")) {
    if (!Array.isArray(manifest.postMigrationRemediations)) {
      errors.push("post-migration commit-trailer remediation records must be an array");
    } else {
      for (const record of manifest.postMigrationRemediations) {
        if (!record || typeof record !== "object" || Array.isArray(record) || !Number.isInteger(record.pullRequest) ||
            record.pullRequest < 1 || !isValidCommitSha(record.mergeCommitSha) ||
            typeof record.reason !== "string" || !record.reason.trim() || record.source !== "pull-request-event-record" ||
            !record.eventMetadata || typeof record.eventMetadata !== "object" || Array.isArray(record.eventMetadata)) {
          errors.push("post-migration commit-trailer remediation contains a malformed record"); continue;
        }
        if (!POST_MIGRATION_REMEDIATION_ALLOWLIST.has(record.pullRequest) ||
            POST_MIGRATION_REMEDIATION_ALLOWLIST.get(record.pullRequest) !== record.mergeCommitSha) {
          errors.push("post-migration remediation is not allowlisted for this exact PR and merge SHA"); continue;
        }
        if (records.has(record.pullRequest) || seenShas.has(record.mergeCommitSha)) {
          errors.push("post-migration remediation duplicates a PR or merge commit"); continue;
        }
        if (record.eventMetadata.schemaVersion !== 3 || Object.hasOwn(record.eventMetadata, "occurredAt")) {
          errors.push("post-migration remediation must use timestamp-free schemaVersion 3 event metadata"); continue;
        }
        try { validateEventMetadata(record.eventMetadata, { requireRunIdField: true }); }
        catch (error) { errors.push("PR #" + record.pullRequest + " post-migration remediation metadata is invalid: " + error.message); continue; }
        records.set(record.pullRequest, record);
        seenShas.add(record.mergeCommitSha);
      }
    }
  }
  return records;
}

function sameEventIdentityExceptOccurredAt(left, right) {
  return !!left && !!right &&
    left.taskId === right.taskId &&
    left.executionId === right.executionId &&
    left.eventId === right.eventId &&
    (left.runId ?? null) === (right.runId ?? null) &&
    JSON.stringify(left.runCorrelation ?? null) === JSON.stringify(right.runCorrelation ?? null) &&
    (left.recordedAt ?? null) === (right.recordedAt ?? null);
}

function parseSourceCommitRemediationManifest(manifest, errors) {
  const records = new Map();
  if (manifest === null || manifest === undefined) return records;
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    errors.push("source-commit remediation manifest is malformed");
    return records;
  }
  const cohorts = [
    {
      cutoffKey: "sourceCommitRemediationCutoffAt",
      recordsKey: "sourceCommitRemediations",
      cutoff: SOURCE_COMMIT_REMEDIATION_CUTOFF,
      allowlist: SOURCE_COMMIT_REMEDIATION_ALLOWLIST,
      label: "historical"
    },
    {
      cutoffKey: "pr513SourceCommitRemediationCutoffAt",
      recordsKey: "pr513SourceCommitRemediations",
      cutoff: PR513_SOURCE_COMMIT_REMEDIATION_CUTOFF,
      allowlist: PR513_SOURCE_COMMIT_REMEDIATION_ALLOWLIST,
      label: "PR #513"
    }
  ];
  const seenShas = new Set();
  for (const cohort of cohorts) {
    const hasCutoff = Object.hasOwn(manifest, cohort.cutoffKey);
    const hasRecords = Object.hasOwn(manifest, cohort.recordsKey);
    if (!hasCutoff && !hasRecords) continue;
    if (!hasCutoff || !hasRecords || manifest[cohort.cutoffKey] !== cohort.cutoff || !Array.isArray(manifest[cohort.recordsKey])) {
      errors.push(cohort.label + " source-commit remediation manifest is malformed or has a different code-enforced cutoff");
      continue;
    }
    try { validateUtcTimestamp(manifest[cohort.cutoffKey], cohort.label + " source-commit remediation cutoffAt"); }
    catch (error) { errors.push(error.message); continue; }
    for (const record of manifest[cohort.recordsKey]) {
      const allowedKeys = ["pullRequest", "commitSha", "sourceCommittedAt", "reason", "originalEventMetadata", "correctedEventMetadata"];
      if (!record || typeof record !== "object" || Array.isArray(record) ||
          Object.keys(record).sort().join("|") !== allowedKeys.slice().sort().join("|") ||
          !Number.isInteger(record.pullRequest) || !isValidCommitSha(record.commitSha) ||
          typeof record.sourceCommittedAt !== "string" || typeof record.reason !== "string" || !record.reason.trim() ||
          !record.originalEventMetadata || typeof record.originalEventMetadata !== "object" || Array.isArray(record.originalEventMetadata) ||
          !record.correctedEventMetadata || typeof record.correctedEventMetadata !== "object" || Array.isArray(record.correctedEventMetadata)) {
        errors.push(cohort.label + " source-commit remediation contains a malformed or unexpected record"); continue;
      }
      const allowedPr = cohort.allowlist.get(record.pullRequest);
      if (!allowedPr || allowedPr.get(record.commitSha) !== record.sourceCommittedAt) {
        errors.push(cohort.label + " source-commit remediation is not allowlisted for this exact PR, commit SHA, and source timestamp"); continue;
      }
      const key = record.pullRequest + ":" + record.commitSha;
      if (records.has(key) || seenShas.has(record.commitSha)) {
        errors.push("source-commit remediation duplicates PR #" + record.pullRequest + " commit " + record.commitSha); continue;
      }
      try {
        validateEventMetadata(record.originalEventMetadata, { requireRunIdField: true });
        validateEventMetadata(record.correctedEventMetadata, { requireRunIdField: true });
        validateUtcTimestamp(record.sourceCommittedAt, "source-commit remediation sourceCommittedAt");
      } catch (error) {
        errors.push("PR #" + record.pullRequest + " source-commit remediation metadata is invalid: " + error.message); continue;
      }
      if (Date.parse(record.sourceCommittedAt) > Date.parse(manifest[cohort.cutoffKey]) ||
          Date.parse(record.originalEventMetadata.occurredAt) <= Date.parse(record.sourceCommittedAt) ||
          record.correctedEventMetadata.occurredAt !== record.sourceCommittedAt ||
          !sameEventIdentityExceptOccurredAt(record.originalEventMetadata, record.correctedEventMetadata)) {
        errors.push("PR #" + record.pullRequest + " source-commit remediation violates its fixed timestamp or identity-preservation policy"); continue;
      }
      records.set(key, record);
      seenShas.add(record.commitSha);
    }
  }
  return records;
}

function validateAgentEventSnapshot(snapshot, remediationManifest = null) {
  const errors = [];
  const remediations = parseRemediationManifest(remediationManifest, errors);
  const appliedRemediations = new Set();
  const sourceCommitRemediations = parseSourceCommitRemediationManifest(remediationManifest, errors);
  const appliedSourceCommitRemediations = new Set();
  if (!snapshot || typeof snapshot !== "object" || !Array.isArray(snapshot.issues) ||
      !Array.isArray(snapshot.pullRequests) || !Array.isArray(snapshot.comments)) {
    return { ok: false, effectiveAt: null, issuesChecked: 0, pullRequestsChecked: 0, commitsChecked: 0, commentsChecked: 0, reviewsChecked: 0, workflowChecksChecked: 0, errors: ["event snapshot is incomplete, including its comment/review inventory"] };
  }
  const activation = snapshot.pullRequests.find(pr => pr.number === EFFECTIVE_PR_NUMBER);
  if (!activation || !activation.mergedAt || !activation.mergeCommitSha || !activation.mergeCommit || activation.mergeCommit.unavailable || activation.mergeCommit.sha !== activation.mergeCommitSha) {
    errors.push("M-11 activation PR #" + EFFECTIVE_PR_NUMBER + " is missing its mergedAt or mergeCommitSha source record");
    return { ok: false, effectiveAt: null, issuesChecked: 0, pullRequestsChecked: 0, commitsChecked: 0, workflowChecksChecked: 0, errors };
  }
  let effectiveAt;
  try {
    validateUtcTimestamp(activation.mergedAt, "M-11 activation mergedAt");
    effectiveAt = activation.mergedAt;
    validateUtcTimestamp(activation.mergeCommit.committedAt, "M-11 activation merge commit timestamp");
    if (Date.parse(activation.mergeCommit.committedAt) > Date.parse(effectiveAt)) errors.push("M-11 activation merge commit timestamp is later than the source-native PR mergedAt");
  } catch (error) { errors.push(error.message); return { ok: false, effectiveAt: null, issuesChecked: 0, pullRequestsChecked: 0, commitsChecked: 0, workflowChecksChecked: 0, errors }; }

  const trailerActivation = snapshot.pullRequests.find(pr => pr.number === TRAILER_EFFECTIVE_PR_NUMBER);
  let trailerEffectiveAt = null;
  if (trailerActivation && trailerActivation.mergedAt) {
    try { validateUtcTimestamp(trailerActivation.mergedAt, "M-11 commit-trailer activation mergedAt"); trailerEffectiveAt = trailerActivation.mergedAt; }
    catch (error) { errors.push(error.message); }
  }

  const seenEventIds = new Map();
  const eventRecords = [];
  let issuesChecked = 0, pullRequestsChecked = 0, commitsChecked = 0;
  for (const issue of snapshot.issues) {
    const authored = isAssistantAuthored(issue);
    const createdAfterActivation = typeof issue.createdAt === "string" && Date.parse(issue.createdAt) > Date.parse(effectiveAt);
    if (!authored && !issue.body?.includes(EVENT_START) && !issue.body?.includes(EVENT_END) && !issue.body?.includes(EVENT_V2_START) && !issue.body?.includes(EVENT_V2_END)) continue;
    const metadata = validateEventBody(issue, "issue #" + issue.number, effectiveAt, seenEventIds, errors, authored && createdAfterActivation, "createdAt", "issue", issue.number);
    if (metadata) { issuesChecked += 1; eventRecords.push({ source: "issue #" + issue.number, record: issue, metadata }); }
  }

  for (const pr of snapshot.pullRequests) {
    const authored = isAssistantAuthored(pr);
    const createdAfterActivation = typeof pr.createdAt === "string" && Date.parse(pr.createdAt) > Date.parse(effectiveAt);
    if (!authored && !pr.body?.includes(EVENT_START) && !pr.body?.includes(EVENT_END) && !pr.body?.includes(EVENT_V2_START) && !pr.body?.includes(EVENT_V2_END)) continue;
    const eventMetadata = validateEventBody(pr, "PR #" + pr.number, effectiveAt, seenEventIds, errors, authored && createdAfterActivation, "createdAt", "pull_request", pr.number);
    if (eventMetadata) { pullRequestsChecked += 1; eventRecords.push({ source: "PR #" + pr.number, record: pr, metadata: eventMetadata }); }

    const mergedAfterActivation = authored && typeof pr.mergedAt === "string" && Date.parse(pr.mergedAt) > Date.parse(effectiveAt);
    const mergedAfterTrailerActivation = authored && typeof pr.mergedAt === "string" && trailerEffectiveAt !== null && Date.parse(pr.mergedAt) > Date.parse(trailerEffectiveAt);
    const auditRelevant = authored && (pr.eventTracked === true || createdAfterActivation || mergedAfterActivation);
    const commits = Array.isArray(pr.commits) ? pr.commits : [];
    if (auditRelevant && commits.length === 0) errors.push("assistant-authored PR #" + pr.number + " has no source-native commit inventory");
    if (auditRelevant && commits.length && pr.headSha && !commits.some(commit => commit.sha === pr.headSha)) {
      errors.push("assistant-authored PR #" + pr.number + " commit inventory omits its head SHA");
    }
    for (const commit of commits) {
      if (!commit || !commit.sha) {
        errors.push("PR #" + pr.number + " contains a commit without a source SHA");
        continue;
      }
      const committedAfterActivation = typeof commit.committedAt === "string" && Date.parse(commit.committedAt) > Date.parse(effectiveAt);
      if (!auditRelevant || !committedAfterActivation) continue;
      commitsChecked += 1;
      try { validateUtcTimestamp(commit.committedAt, "PR #" + pr.number + " commit committedAt"); }
      catch (error) { errors.push("PR #" + pr.number + " commit " + commit.sha + " has an invalid timestamp: " + error.message); continue; }
      if (parseCommitTrailers(commit.message).values["Agent-Id"] !== undefined) errors.push("PR #" + pr.number + " commit " + commit.sha + " contains a forbidden Agent-Id trailer");
      const parsed = parseCommitTrailers(commit.message);
      const sourceRemediationKey = pr.number + ":" + commit.sha;
      const sourceRemediation = sourceCommitRemediations.get(sourceRemediationKey) || null;
      const hasIdentityTrailer = REQUIRED_COMMIT_TRAILERS.some(name => parsed.values[name] !== undefined);
      if (hasIdentityTrailer || sourceRemediation) {
        const metadata = validateCommitMetadata(
          commit,
          "PR #" + pr.number + " commit " + commit.sha,
          seenEventIds,
          errors,
          false,
          null,
          "PR #" + pr.number,
          sourceRemediation
        );
        if (metadata) {
          if (sourceRemediation) appliedSourceCommitRemediations.add(sourceRemediationKey);
          eventRecords.push({ source: "PR #" + pr.number + " commit " + commit.sha, record: commit, metadata, pullRequestNumber: pr.number });
          if (Date.parse(metadata.occurredAt) < Date.parse(effectiveAt)) errors.push("PR #" + pr.number + " commit " + commit.sha + " event Occurred-At predates M-11 activation");
        }
      }
    }

    const requiresMergeTrailers = authored && ((pr.number === TRAILER_EFFECTIVE_PR_NUMBER && typeof pr.mergedAt === "string") || mergedAfterTrailerActivation);
    if (requiresMergeTrailers) {
      if (!pr.mergeCommitSha || !pr.mergeCommit) {
        errors.push("assistant-authored PR #" + pr.number + " merged after M-11 activation without a retrievable merge commit");
      } else {
        if (pr.mergeCommit.sha !== pr.mergeCommitSha) errors.push("PR #" + pr.number + " merge commit SHA does not match its source-native PR mergeCommitSha");
        const mergeSource = "PR #" + pr.number + " merge commit " + pr.mergeCommitSha;
        const mergeTrailers = parseCommitTrailers(pr.mergeCommit.message);
        const remediation = remediations.get(pr.number);
        const hasMergeIdentityTrailers = REQUIRED_COMMIT_TRAILERS.some(name => mergeTrailers.values[name] !== undefined);
        if (!hasMergeIdentityTrailers && remediation) {
          appliedRemediations.add(pr.number);
          if (remediation.mergeCommitSha !== pr.mergeCommitSha) errors.push(mergeSource + " does not match the exact SHA in its remediation record");
          if (!eventMetadata || !sameRemediationMetadata(remediation.eventMetadata, eventMetadata)) {
            errors.push(mergeSource + " remediation metadata does not exactly match the PR's source-native event record");
          }
          if (remediation.eventMetadata?.occurredAt && pr.createdAt && Date.parse(remediation.eventMetadata.occurredAt) !== Date.parse(pr.createdAt)) {
            errors.push(mergeSource + " remediation metadata does not exactly match the PR's source-native event record: legacy occurredAt differs from createdAt");
          }
          try {
            validateUtcTimestamp(pr.mergedAt, mergeSource + " mergedAt");
            validateUtcTimestamp(pr.mergeCommit.committedAt, mergeSource + " committedAt");
            if (remediation.cutoffAt &&
                (Date.parse(pr.mergedAt) > Date.parse(remediation.cutoffAt) ||
                 Date.parse(pr.mergeCommit.committedAt) > Date.parse(remediation.cutoffAt))) {
              errors.push(mergeSource + " is later than its exact remediation cutoff");
            }
            if (eventMetadata?.occurredAt && Date.parse(eventMetadata.occurredAt) < Date.parse(effectiveAt)) {
              errors.push(mergeSource + " remediation event Occurred-At predates M-11 activation");
            }
            if (eventMetadata?.occurredAt && Date.parse(eventMetadata.occurredAt) > Date.parse(pr.mergeCommit.committedAt)) {
              errors.push(mergeSource + " remediation event Occurred-At is later than the source-native commit timestamp");
            }
          } catch (error) { errors.push(error.message); }
        } else {
          if (remediation) errors.push(mergeSource + " has identity trailers and must not use a missing-trailer remediation");
          const metadata = validateCommitMetadata(pr.mergeCommit, mergeSource, seenEventIds, errors, true, "PR #" + pr.number, "PR #" + pr.number, null, eventMetadata);
          if (metadata) {
            eventRecords.push({ source: mergeSource, record: pr.mergeCommit, metadata, pullRequestNumber: pr.number });
            if (Date.parse(metadata.occurredAt) < Date.parse(effectiveAt)) errors.push(mergeSource + " event Occurred-At predates M-11 activation");
          }
        }
        if (pr.mergeCommit.committedAt && Date.parse(pr.mergeCommit.committedAt) < Date.parse(effectiveAt)) {
          errors.push("PR #" + pr.number + " merge commit predates the M-11 activation boundary");
        }
        if (pr.mergeCommit.committedAt && Date.parse(pr.mergedAt) < Date.parse(pr.mergeCommit.committedAt)) {
          errors.push("PR #" + pr.number + " mergedAt precedes its merge commit timestamp");
        }
      }
    }
  }

  const knownParents = new Set([
    ...snapshot.issues.map(issue => issue.number),
    ...snapshot.pullRequests.map(pr => pr.number)
  ]);
  const seenSourceIds = new Set();
  let commentsChecked = 0, reviewsChecked = 0;
  for (const item of snapshot.comments) {
    const sourceKind = item && item.kind;
    const source = sourceKind === "issue_comment" ? "issue comment" :
      sourceKind === "pull_request_comment" ? "PR conversation comment" :
      sourceKind === "pull_request_review" ? "PR review" :
      sourceKind === "pull_request_review_comment" ? "inline PR review comment" : "unknown comment/review";
    if (!item || !Number.isInteger(item.id) || item.id < 1) {
      errors.push(source + " inventory contains a record without a valid source-native numeric ID");
      continue;
    }
    if (!Number.isInteger(item.parentNumber) || !knownParents.has(item.parentNumber)) {
      errors.push(source + " #" + item.id + " has a missing or unknown parent issue/PR number");
      continue;
    }
    if (!["issue_comment", "pull_request_comment", "pull_request_review", "pull_request_review_comment"].includes(sourceKind)) {
      errors.push(source + " #" + item.id + " has an unsupported source kind");
      continue;
    }
    const sourceId = sourceKind + ":" + item.id;
    if (seenSourceIds.has(sourceId)) errors.push(source + " inventory duplicates source-native ID " + item.id);
    else seenSourceIds.add(sourceId);
    if (sourceKind !== "issue_comment" && !snapshot.pullRequests.some(pr => pr.number === item.parentNumber)) {
      errors.push(source + " #" + item.id + " is not attached to a pull request");
      continue;
    }
    const authored = isAssistantAuthored(item);
    const hasEventMarkers = typeof item.body === "string" &&
      (item.body.includes(EVENT_START) || item.body.includes(EVENT_END) || item.body.includes(EVENT_V2_START) || item.body.includes(EVENT_V2_END));
    if (!authored && !hasEventMarkers) continue;
    const timestampLabel = sourceKind === "pull_request_review" ? "submittedAt" : "createdAt";
    const sourceTimestamp = item[timestampLabel];
    if (!sourceTimestamp) {
      errors.push(source + " #" + item.id + " is missing its source-native " + timestampLabel + " timestamp");
      continue;
    }
    try { validateUtcTimestamp(sourceTimestamp, source + " #" + item.id + " " + timestampLabel); }
    catch (error) {
      errors.push(source + " #" + item.id + " has an invalid source-native timestamp: " + error.message);
      continue;
    }
    const createdAfterActivation = Date.parse(sourceTimestamp) > Date.parse(effectiveAt);
    // Pre-activation comment/review records are immutable historical evidence.
    // Do not retroactively impose the current event schema on legacy blocks.
    if (!createdAfterActivation) continue;
    const metadata = validateEventBody(
      item,
      source + " #" + item.id + " on #" + item.parentNumber,
      effectiveAt,
      seenEventIds,
      errors,
      authored,
      timestampLabel,
      sourceKind === "issue_comment" ? "issue" : "pull_request",
      item.parentNumber
    );
    if (metadata) {
      if (sourceKind === "pull_request_review") reviewsChecked += 1;
      else commentsChecked += 1;
      eventRecords.push({
        source: source + " #" + item.id + " on #" + item.parentNumber,
        record: item,
        metadata
      });
    }
  }

  for (const [number] of remediations) {
    if (snapshot.pullRequests.some(pr => pr.number === number) && !appliedRemediations.has(number)) {
      errors.push("PR #" + number + " remediation record was not applied to its exact missing-trailer merge commit");
    }
  }
  for (const [key, remediation] of sourceCommitRemediations) {
    if (!appliedSourceCommitRemediations.has(key)) {
      errors.push("PR #" + remediation.pullRequest + " source-commit remediation was not applied to its exact source-native commit");
    }
  }
  const workflow = validateWorkflowEvidence(snapshot, errors);
  for (const event of eventRecords) {
    const runId = event.metadata.runId;
    if (runId === null) continue;
    if (typeof runId !== "string" || !isDecimalInteger(runId)) {
      errors.push(event.source + " has a non-numeric external runId");
      continue;
    }
    const run = workflow.runMap.get(Number(runId));
    if (!run || (run.unavailable && !run.legacy)) {
      errors.push(event.source + " references missing workflow run #" + runId);
      continue;
    }
    if (run.legacy) continue;
    // Issue/PR body events describe the source object that triggered the run,
    // so their source-native timestamp must precede run creation. Conversation
    // comments are different: assistant-authored comments can be emitted by
    // the referenced run after it starts or completes. Their timestamp is
    // already checked against the source-native comment.createdAt above, and
    // runId is checked for exact existence here; imposing the trigger ordering
    // on comments rejects valid run-authored evidence.
    const isConversationComment = event.record && typeof event.record.kind === "string";
    const isCommitEvent = event.record && typeof event.record.committedAt === "string";
    if (!isConversationComment && !isCommitEvent) {
      const eventTimestamp = event.record?.kind === "pull_request_review"
        ? event.record.submittedAt || event.metadata?.occurredAt || null
        : event.record?.createdAt || event.metadata?.occurredAt || null;
      // Issue/PR body events and submitted reviews trigger their workflow and
      // must predate run creation. Comments and commits are durable outputs
      // that may be recorded after the execution run completes; their runId
      // is a correlation link, not a claim that GitHub created them in-run.
      if (eventTimestamp && run.createdAt && Date.parse(eventTimestamp) > Date.parse(run.createdAt)) {
        errors.push(event.source + " event time is later than workflow run #" + runId + " start time");
      }
      if (eventTimestamp && run.updatedAt && Date.parse(eventTimestamp) > Date.parse(run.updatedAt)) {
        errors.push(event.source + " event time is later than workflow run #" + runId + " completion/update time");
      }
    }
    const associatedPullRequest = Number.isInteger(event.pullRequestNumber)
      ? event.pullRequestNumber
      : event.record && Number.isInteger(event.record.number)
        ? event.record.number
        : event.record && typeof event.record.kind === "string" && event.record.kind.startsWith("pull_request_")
          ? event.record.parentNumber
          : null;
    if (Number.isInteger(associatedPullRequest) && run.pullRequests && run.pullRequests.length &&
        !run.pullRequests.includes(associatedPullRequest)) {
      errors.push(event.source + " runId does not link back to pull request #" + associatedPullRequest);
    }
  }
  return {
    ok: errors.length === 0,
    effectiveAt,
    issuesChecked,
    pullRequestsChecked,
    commitsChecked,
    commentsChecked,
    reviewsChecked,
    workflowChecksChecked: workflow.checked,
    workflowRunsChecked: workflow.runs,
    eventRunIdsChecked: eventRecords.filter(event => event.metadata.runId !== null).length,
    remediationsApplied: appliedRemediations.size,
    sourceCommitRemediationsApplied: appliedSourceCommitRemediations.size,
    errors
  };
}

function main() {
  const file = process.argv[2];
  if (!file) {
    process.stderr.write("usage: node scripts/agent-event-audit.js <event-snapshot.json>\n");
    process.exitCode = 2;
    return;
  }
  let snapshot, remediationManifest;
  try {
    snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
    const remediationFile = process.argv[3] || require("node:path").join(__dirname, "../docs/agent-event-remediations.json");
    remediationManifest = JSON.parse(fs.readFileSync(remediationFile, "utf8"));
  }
  catch (error) {
    process.stderr.write(JSON.stringify({ ok: false, errors: ["cannot read event snapshot or remediation manifest: " + error.message] }) + "\n");
    process.exitCode = 2;
    return;
  }
  const result = validateAgentEventSnapshot(snapshot, remediationManifest);
  process.stdout.write(JSON.stringify(result) + "\n");
  if (!result.ok) process.exitCode = 1;
}

if (require.main === module) main();
module.exports = {
  EFFECTIVE_PR_NUMBER,
  parseCommitTrailers,
  validateEventBody,
  validateCommitMetadata,
  parseSourceCommitRemediationManifest,
  sameEventIdentityExceptOccurredAt,
  validateWorkflowEvidence,
  validateAgentEventSnapshot
};
