"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  createEventMetadata,
  validateEventMetadata,
  validateUtcTimestamp,
  renderEventMetadata,
  parseEventMetadata,
  toCommitTrailers
} = require("../scripts/agent-event-metadata");

test("creates stable logical agent identity with unique execution and event IDs", () => {
  const env = { AGENT_ID: "wallet-money-tracker-agent", GITHUB_RUN_ID: "49276483792", ISSUE_CREATED_AT: "2026-12-14T11:30:00Z" };
  const first = createEventMetadata(env);
  const second = createEventMetadata(env);
  assert.equal(first.agentId, second.agentId);
  assert.notEqual(first.executionId, second.executionId);
  assert.notEqual(first.eventId, second.eventId);
  assert.equal(first.occurredAt, env.ISSUE_CREATED_AT);
  assert.equal(first.runId, env.GITHUB_RUN_ID);
});

test("reads authoritative issue creation time from the GitHub event payload", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-event-"));
  const file = path.join(root, "event.json");
  fs.writeFileSync(file, JSON.stringify({ issue: { created_at: "2026-12-14T11:30:00Z" } }));
  assert.equal(createEventMetadata({ GITHUB_EVENT_NAME: "issues", GITHUB_EVENT_PATH: file }).occurredAt, "2026-12-14T11:30:00Z");
  fs.rmSync(root, { recursive: true, force: true });
});

test("requires strict UTC RFC 3339 event timestamps", () => {
  assert.equal(validateUtcTimestamp("2026-12-14T11:30:00.123Z"), "2026-12-14T11:30:00.123Z");
  assert.throws(() => validateUtcTimestamp("2026-12-14T19:30:00+08:00"), /UTC RFC 3339/);
  assert.throws(() => validateUtcTimestamp("not-a-time"), /UTC RFC 3339/);
  assert.throws(() => validateUtcTimestamp("2026-02-31T11:30:00Z"), /invalid calendar date/);
  assert.throws(() => validateEventMetadata({ agentId: "agent-a", executionId: "exec-a", occurredAt: "2026-12-14T19:30:00+08:00" }), /UTC RFC 3339/);
});

test("requires an explicit nullable runId field in workspace execution records", () => {
  const metadata = createEventMetadata({});
  assert.doesNotThrow(() => validateEventMetadata(metadata, { requireRunIdField: true }));
  const { runId, ...missingRunId } = metadata;
  assert.equal(runId, null);
  assert.throws(() => validateEventMetadata(missingRunId, { requireRunIdField: true }), /runId field must be present/);
});

test("renders and parses a machine-readable issue/PR metadata block", () => {
  const metadata = createEventMetadata({ ISSUE_CREATED_AT: "2026-12-14T11:30:00Z" });
  const body = "Issue description\n\n" + renderEventMetadata(metadata);
  assert.deepEqual(parseEventMetadata(body), { schemaVersion: 1, ...metadata });
  assert.throws(() => parseEventMetadata("no metadata"), /markers/);
});

test("emits commit trailers and includes run ID only when applicable", () => {
  const metadata = createEventMetadata({ ISSUE_CREATED_AT: "2026-12-14T11:30:00Z", GITHUB_RUN_ID: "49276483792" });
  const trailers = toCommitTrailers(metadata);
  assert.match(trailers, /Agent-Id: wallet-money-tracker-agent/);
  assert.match(trailers, /Execution-Id: exec-/);
  assert.match(trailers, /Event-Id: evt-/);
  assert.match(trailers, /Occurred-At: 2026-12-14T11:30:00Z/);
  assert.match(trailers, /Run-Id: 49276483792/);
  assert.doesNotMatch(toCommitTrailers(createEventMetadata({})), /Run-Id:/);
});
