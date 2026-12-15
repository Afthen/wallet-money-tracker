"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  extractTopLevelMarkedBlock,
  extractFencedCode,
  scanIssueReferences,
  parseKnownTrailers,
  isHexSha,
  isDecimalInteger
} = require("../scripts/structured-text");

test("marked metadata extraction ignores marker text inside fenced examples", () => {
  const body = [
    "Example:",
    "```md",
    "<!-- task:start -->",
    "<!-- task:end -->",
    "```",
    "<!-- task:start -->",
    "```json",
    "{\"schemaVersion\":1}",
    "```",
    "<!-- task:end -->"
  ].join("\n");
  const block = extractTopLevelMarkedBlock(body, "<!-- task:start -->", "<!-- task:end -->");
  assert.ok(block);
  const parsed = extractFencedCode(block, "json");
  assert.equal(parsed.ok, true);
  assert.deepEqual(JSON.parse(parsed.content), { schemaVersion: 1 });
});

test("marked metadata extraction rejects duplicate and reversed markers", () => {
  assert.throws(
    () => extractTopLevelMarkedBlock("<!-- s -->\n<!-- s -->\n<!-- e -->", "<!-- s -->", "<!-- e -->"),
    /missing, incomplete, or duplicated/
  );
  assert.throws(
    () => extractTopLevelMarkedBlock("<!-- e -->\n<!-- s -->", "<!-- s -->", "<!-- e -->"),
    /missing, incomplete, or duplicated/
  );
});

test("fenced JSON extraction requires one closed JSON fence", () => {
  assert.equal(extractFencedCode("```json\n{}\n```", "json").content, "{}");
  assert.equal(extractFencedCode("```json\n{}\n```\n```json\n{}\n```", "json").ok, false);
  assert.equal(extractFencedCode("```json\n{}\n", "json").ok, false);
});

test("issue reference scanner ignores fenced and inline code and enforces token boundaries", () => {
  const body = [
    "Closes #12 and fixes (#34).",
    "Do not parse x#56 or #78suffix or #90x.",
    "Inline code `#100` is not a reference.",
    "```text",
    "Superseded by #101",
    "```",
    "Superseded by #102"
  ].join("\n");
  assert.deepEqual(scanIssueReferences(body), [12, 34, 102]);
  assert.deepEqual(scanIssueReferences(body, "superseded by"), [102]);
});

test("commit trailer parsing reads only the final trailer paragraph and detects duplicates", () => {
  const known = new Set(["Task-Id", "Run-Id"]);
  const parsed = parseKnownTrailers("Run-Id: 123\n\nSubject mentions Run-Id: 456\n\nTask-Id: task-1\nRun-Id: 789", known);
  assert.deepEqual(parsed.values, { "Task-Id": "task-1", "Run-Id": "789" });
  assert.deepEqual(parsed.duplicates, []);
  const duplicate = parseKnownTrailers("Subject\n\nRun-Id: 123\nRun-Id: 456", known);
  assert.deepEqual(duplicate.duplicates, ["Run-Id"]);
});

test("numeric and SHA validation use exact character and length rules", () => {
  assert.equal(isDecimalInteger("0"), true);
  assert.equal(isDecimalInteger("01"), true);
  assert.equal(isDecimalInteger("1a"), false);
  assert.equal(isHexSha("a".repeat(40)), true);
  assert.equal(isHexSha("g".repeat(40)), false);
  assert.equal(isHexSha("a".repeat(41)), false);
});
