"use strict";

const fs = require("node:fs");
const crypto = require("node:crypto");

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const UTC_RFC3339 = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z$/;
const START = "<!-- agent-event:v1 -->";
const END = "<!-- /agent-event:v1 -->";
const DEFAULT_AGENT_ID = "wallet-money-tracker-agent";

function validateUtcTimestamp(value, field = "occurredAt") {
  if (typeof value !== "string" || !UTC_RFC3339.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error(field + " must be a valid UTC RFC 3339 timestamp ending in Z.");
  }
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(value);
  const [, year, month, day, hour, minute, second] = parts.map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) {
    throw new Error(field + " contains an invalid calendar date or time.");
  }
  return value;
}

function eventOccurredAt(env = process.env) {
  if (typeof env.ISSUE_CREATED_AT === "string" && env.ISSUE_CREATED_AT) {
    return validateUtcTimestamp(env.ISSUE_CREATED_AT);
  }
  if (env.GITHUB_EVENT_NAME === "issues" && typeof env.GITHUB_EVENT_PATH === "string" && env.GITHUB_EVENT_PATH) {
    let event;
    try { event = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8")); }
    catch (error) { throw new Error("cannot read authoritative GitHub event payload: " + error.message); }
    if (event.issue && typeof event.issue.created_at === "string") {
      return validateUtcTimestamp(event.issue.created_at);
    }
  }
  return new Date().toISOString();
}

function validateEventMetadata(value, options = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("event metadata must be an object.");
  for (const field of ["agentId", "executionId"]) {
    if (typeof value[field] !== "string" || !ID.test(value[field])) throw new Error(field + " has an invalid format.");
  }
  if (value.eventId !== undefined && (typeof value.eventId !== "string" || !ID.test(value.eventId))) {
    throw new Error("eventId has an invalid format.");
  }
  validateUtcTimestamp(value.occurredAt);
  if (options.requireRunIdField && !Object.hasOwn(value, "runId")) throw new Error("runId field must be present (null when not applicable).");
  if (options.requireRunId && (typeof value.runId !== "string" || !ID.test(value.runId))) {
    throw new Error("runId is required and must have a valid format.");
  }
  if (value.runId !== undefined && value.runId !== null && (typeof value.runId !== "string" || !ID.test(value.runId))) {
    throw new Error("runId has an invalid format.");
  }
  if (value.recordedAt !== undefined) validateUtcTimestamp(value.recordedAt, "recordedAt");
  if (value.agentId === value.executionId || value.agentId === value.eventId || value.executionId === value.eventId) {
    throw new Error("agent, execution, and event identifiers must be distinct.");
  }
  return value;
}

function createEventMetadata(env = process.env) {
  const metadata = {
    agentId: env.AGENT_ID || DEFAULT_AGENT_ID,
    executionId: "exec-" + crypto.randomUUID(),
    eventId: "evt-" + crypto.randomUUID(),
    occurredAt: eventOccurredAt(env),
    runId: env.GITHUB_RUN_ID || null
  };
  return validateEventMetadata(metadata);
}

function renderEventMetadata(value) {
  validateEventMetadata(value);
  const record = { schemaVersion: 1, ...value };
  return START + "\n```json\n" + JSON.stringify(record, null, 2) + "\n```\n" + END;
}

function parseEventMetadata(body) {
  if (typeof body !== "string") throw new Error("event record body must be a string.");
  const start = body.indexOf(START), end = body.indexOf(END);
  if (start < 0 || end < start || body.indexOf(START, start + START.length) >= 0 || body.indexOf(END, end + END.length) >= 0) {
    throw new Error("event metadata markers are missing, incomplete, or duplicated.");
  }
  const block = body.slice(start + START.length, end);
  const match = block.match(/```json\s*([\s\S]*?)```/i);
  if (!match) throw new Error("event metadata must contain a fenced JSON object.");
  const value = JSON.parse(match[1]);
  if (value.schemaVersion !== 1) throw new Error("event metadata schemaVersion must equal 1.");
  return validateEventMetadata(value);
}

function toCommitTrailers(value) {
  validateEventMetadata(value);
  const lines = [
    "Agent-Id: " + value.agentId,
    "Execution-Id: " + value.executionId,
    "Event-Id: " + (value.eventId || "evt-" + crypto.randomUUID()),
    "Occurred-At: " + value.occurredAt
  ];
  if (value.runId) lines.push("Run-Id: " + value.runId);
  if (value.recordedAt) lines.push("Recorded-At: " + value.recordedAt);
  return lines.join("\n");
}

module.exports = {
  DEFAULT_AGENT_ID,
  eventOccurredAt,
  validateUtcTimestamp,
  validateEventMetadata,
  createEventMetadata,
  renderEventMetadata,
  parseEventMetadata,
  toCommitTrailers
};
