"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  parseSourceCommitRemediationManifest,
  validateCommitMetadata,
  validateAgentEventSnapshot
} = require("./agent-event-audit");
const { renderEventMetadata } = require("./agent-event-metadata");

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/agent-event-remediations.json"), "utf8"));
const records = manifest.sourceCommitRemediations;
const bySha = sha => records.find(record => record.commitSha === sha);
function commitFor(record) {
  const metadata = record.originalEventMetadata;
  return {
    sha: record.commitSha,
    committedAt: record.sourceCommittedAt,
    message: [
      "governance: immutable source commit",
      "",
      "Task-Id: " + metadata.taskId,
      "Execution-Id: " + metadata.executionId,
      "Event-Id: " + metadata.eventId,
      "Occurred-At: " + metadata.occurredAt
    ].join("\n")
  };
}
function clone(value) { return structuredClone(value); }
function parse(value) {
  const errors = [];
  const parsed = parseSourceCommitRemediationManifest(value, errors);
  return { parsed, errors };
}
function snapshot(commits = records.map(commitFor)) {
  const activationSha = "a".repeat(64);
  const prCreatedAt = "2026-12-16T01:59:00Z";
  return {
    issues: [],
    comments: [],
    workflowRuns: [],
    pullRequests: [
      {
        number: 380,
        mergedAt: "2026-01-01T00:00:00Z",
        mergeCommitSha: activationSha,
        mergeCommit: { sha: activationSha, committedAt: "2026-01-01T00:00:00Z", message: "" }
      },
      {
        number: 481,
        createdAt: prCreatedAt,
        mergedAt: null,
        eventTracked: true,
        headSha: records[1].commitSha,
        body: renderEventMetadata({
          taskId: "issue-505",
          executionId: "exec-pr481-open",
          eventId: "evt-pr481-open",
          occurredAt: prCreatedAt,
          runId: null
        }),
        commits
      }
    ]
  };
}

test("accepts legacy merge-only remediation manifests without source-commit fields", () => {
  const legacy = clone(manifest);
  delete legacy.sourceCommitRemediationCutoffAt;
  delete legacy.sourceCommitRemediations;
  const result = parse(legacy);
  assert.deepEqual(result.errors, []);
  assert.equal(result.parsed.size, 0);
});

test("accepts only the two exact PR #481 source-commit remediation records", () => {
  const result = parse(manifest);
  assert.deepEqual(result.errors, []);
  assert.equal(result.parsed.size, 2);
  assert.equal(result.parsed.get("481:" + records[0].commitSha).correctedEventMetadata.occurredAt, records[0].sourceCommittedAt);
  assert.equal(result.parsed.get("481:" + records[1].commitSha).correctedEventMetadata.occurredAt, records[1].sourceCommittedAt);
});

test("applies corrected metadata while preserving immutable commit event identity", () => {
  for (const record of records) {
    const errors = [];
    const seen = new Map();
    const metadata = validateCommitMetadata(
      commitFor(record),
      "PR #481 commit " + record.commitSha,
      seen,
      errors,
      false,
      null,
      "PR #481",
      record
    );
    assert.deepEqual(errors, []);
    assert.equal(metadata.occurredAt, record.sourceCommittedAt);
    assert.equal(metadata.taskId, record.originalEventMetadata.taskId);
    assert.equal(metadata.executionId, record.originalEventMetadata.executionId);
    assert.equal(metadata.eventId, record.originalEventMetadata.eventId);
  }
});

test("real snapshot counts exactly two source-commit remediations and no synthetic merge remediations", () => {
  const result = validateAgentEventSnapshot(snapshot(), manifest);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.sourceCommitRemediationsApplied, 2);
  assert.equal(result.remediationsApplied, 0);
});

test("rejects wrong PR, wrong SHA, wildcard SHA, and altered source-native timestamp", () => {
  for (const mutate of [
    record => { record.pullRequest = 480; },
    record => { record.commitSha = "f".repeat(64); },
    record => { record.commitSha = "*"; },
    record => { record.sourceCommittedAt = "2026-12-16T02:00:35Z"; }
  ]) {
    const changed = clone(manifest);
    mutate(changed.sourceCommitRemediations[0]);
    assert.ok(parse(changed).errors.length > 0);
  }
});

test("rejects altered task, execution, event, run, or recorded-at identity", () => {
  for (const field of ["taskId", "executionId", "eventId", "runId", "recordedAt"]) {
    const changed = clone(manifest);
    changed.sourceCommitRemediations[0].correctedEventMetadata[field] =
      field === "runId" || field === "recordedAt" ? "altered-value" : "altered-" + field;
    assert.ok(parse(changed).errors.length > 0, field);
  }
});

test("rejects a post-cutoff source timestamp and a duplicate exact-SHA record", () => {
  const postCutoff = clone(manifest);
  postCutoff.sourceCommitRemediations[0].sourceCommittedAt = "2026-12-16T02:00:38Z";
  assert.ok(parse(postCutoff).errors.length > 0);
  const duplicate = clone(manifest);
  duplicate.sourceCommitRemediations.push(clone(duplicate.sourceCommitRemediations[0]));
  assert.ok(parse(duplicate).errors.some(error => error.includes("duplicates")));
});

test("rejects an original metadata record that differs from immutable commit trailers", () => {
  const record = clone(records[0]);
  record.originalEventMetadata.taskId = "issue-999";
  const errors = [];
  validateCommitMetadata(commitFor(records[0]), "PR #481 commit", new Map(), errors, false, null, "PR #481", record);
  assert.ok(errors.some(error => error.includes("original metadata does not exactly match")));
});

test("rejects unreferenced source-commit remediation records", () => {
  const result = validateAgentEventSnapshot(snapshot([]), manifest);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => error.includes("source-commit remediation was not applied")));
});
