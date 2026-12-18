"use strict";

const fs = require("node:fs");
const crypto = require("node:crypto");
const { extractTopLevelMarkedBlock, extractMarkedContent, extractFencedCode, isValidIdentifier } = require("./structured-text");

const START = "<!-- agent-event:v1 -->";
const END = "<!-- /agent-event:v1 -->";

function readDigits(value, start, length) {
  let number = 0;
  for (let index = start; index < start + length; index += 1) {
    const character = value[index];
    if (character < "0" || character > "9") return null;
    number = number * 10 + character.charCodeAt(0) - 48;
  }
  return number;
}

const isValidId = isValidIdentifier;

function validateUtcTimestamp(value, field = "timestamp") {
  if (typeof value !== "string" || value.length < 20 ||
      value[4] !== "-" || value[7] !== "-" || value[10] !== "T" ||
      value[13] !== ":" || value[16] !== ":") {
    throw new Error(field + " must be a valid UTC RFC 3339 timestamp ending in Z.");
  }
  let suffix = 19;
  if (value[suffix] === ".") {
    suffix += 1;
    const fractionStart = suffix;
    while (suffix < value.length && value[suffix] >= "0" && value[suffix] <= "9") suffix += 1;
    const fractionLength = suffix - fractionStart;
    if (fractionLength < 1 || fractionLength > 9) {
      throw new Error(field + " must be a valid UTC RFC 3339 timestamp ending in Z.");
    }
  }
  if (suffix !== value.length - 1 || value[suffix] !== "Z" || !Number.isFinite(Date.parse(value))) {
    throw new Error(field + " must be a valid UTC RFC 3339 timestamp ending in Z.");
  }
  const year = readDigits(value, 0, 4);
  const month = readDigits(value, 5, 2);
  const day = readDigits(value, 8, 2);
  const hour = readDigits(value, 11, 2);
  const minute = readDigits(value, 14, 2);
  const second = readDigits(value, 17, 2);
  if ([year, month, day, hour, minute, second].some(part => part === null)) {
    throw new Error(field + " must be a valid UTC RFC 3339 timestamp ending in Z.");
  }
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
  if (Object.hasOwn(value, "agentId")) throw new Error("agentId is not part of the event contract; use taskId and executionId.");
  for (const field of ["taskId", "executionId", "eventId"]) {
    if (typeof value[field] !== "string" || !isValidId(value[field])) throw new Error(field + " has an invalid format.");
  }
  // Legacy v1 records may retain occurredAt. New v2 records deliberately omit it;\n  // GitHub source-native timestamps are the sole event-time authority.\n  if (value.occurredAt !== undefined) validateUtcTimestamp(value.occurredAt);
  if (options.requireRunIdField && !Object.hasOwn(value, "runId")) throw new Error("runId field must be present (null when not applicable).");
  if (options.requireRunId && (typeof value.runId !== "string" || !isValidId(value.runId))) {
    throw new Error("runId is required and must have a valid format.");
  }
  if (value.runId !== undefined && value.runId !== null && (typeof value.runId !== "string" || !isValidId(value.runId))) {
    throw new Error("runId has an invalid format.");
  }
  if (value.recordedAt !== undefined) validateUtcTimestamp(value.recordedAt, "recordedAt");
  if (new Set([value.taskId, value.executionId, value.eventId]).size !== 3) {
    throw new Error("task, execution, and event identifiers must be distinct.");
  }
  return value;
}

function createEventMetadata(env = process.env, taskId) {
  const metadata = {
    taskId,
    executionId: env.EXECUTION_ID || "exec-" + crypto.randomUUID(),
    eventId: env.EVENT_ID || "evt-" + crypto.randomUUID(),
    occurredAt: env.EXECUTION_OCCURRED_AT || eventOccurredAt(env),
    runId: env.GITHUB_RUN_ID || null
  };
  return validateEventMetadata(metadata);
}

function renderEventMetadata(value) {
  validateEventMetadata(value);
  const record = { schemaVersion: 2, ...value };
  return START + "\n```json\n" + JSON.stringify(record, null, 2) + "\n```\n" + END;
}

function parseEventMetadata(body) {
  if (typeof body !== "string") throw new Error("event record body must be a string.");
  let block;
  try { block = extractTopLevelMarkedBlock(body, START, END); }
  catch { throw new Error("event metadata markers are missing, incomplete, or duplicated."); }
  if (block === null) throw new Error("event metadata markers are missing, incomplete, or duplicated.");
  const markedContent = extractMarkedContent(block, START, END);
  if (markedContent === null) throw new Error("event metadata markers are malformed.");
  const fenced = extractFencedCode(markedContent, "json");
  if (!fenced.ok) throw new Error("event metadata must contain exactly one fenced JSON object.");
  const value = JSON.parse(fenced.content);
  if (value.schemaVersion !== 1 && value.schemaVersion !== 2) throw new Error("event metadata schemaVersion must equal 1 (legacy) or 2 (source-native time).");\n  if (value.schemaVersion === 2 && Object.hasOwn(value, "occurredAt")) throw new Error("schemaVersion 2 event metadata must not duplicate GitHub source-native timestamps.");
  return validateEventMetadata(value);
}

function toCommitTrailers(value) {
  validateEventMetadata(value);
  const lines = [
    "Task-Id: " + value.taskId,
    "Execution-Id: " + value.executionId,
    "Event-Id: " + value.eventId,
    "Occurred-At: " + value.occurredAt
  ];
  if (value.runId) lines.push("Run-Id: " + value.runId);
  if (value.recordedAt) lines.push("Recorded-At: " + value.recordedAt);
  return lines.join("\n");
}

module.exports = {
  eventOccurredAt,
  validateUtcTimestamp,
  isValidId,
  validateEventMetadata,
  createEventMetadata,
  renderEventMetadata,
  parseEventMetadata,
  toCommitTrailers
};
