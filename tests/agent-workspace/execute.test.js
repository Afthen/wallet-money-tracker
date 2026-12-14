"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { validateCommitSha, validateExecutionProfile, loadTask, validateResult } = require("../../scripts/agent-workspace/execute");

test("accepts exact SHA-1 and SHA-256 commit identifiers", () => {
  assert.equal(validateCommitSha("a".repeat(40)), "a".repeat(40));
  assert.equal(validateCommitSha("B".repeat(64)), "b".repeat(64));
});

test("rejects abbreviated, malformed, and injected commit identifiers", () => {
  for (const value of ["", "a".repeat(39), "a".repeat(41), "g".repeat(40), "a".repeat(40) + "; echo bad", null, 42]) {
    assert.throws(() => validateCommitSha(value));
  }
});

test("loads only declared task identifiers", () => {
  const definitions = { tasks: {
    safe: { description: "safe", commands: [["npm", "run", "test"]], requiresChromium: false }
  }};
  assert.equal(loadTask("safe", definitions).commands[0][2], "test");
  for (const value of ["../safe", "safe;whoami", "", "unknown"]) {
    assert.throws(() => loadTask(value, definitions));
  }
});

test("rejects shell commands and arbitrary executable definitions", () => {
  const hostile = [
    ["bash", "-c", "echo pwned"],
    ["npm", "run", "test; echo pwned"],
    ["npm", "run", "test", "--", "untrusted"]
  ];
  for (const command of hostile) {
    assert.throws(() => loadTask("hostile", { tasks: {
      hostile: { description: "hostile", commands: [command], requiresChromium: false }
    }}));
  }
});

test("accepts only the declared ephemeral runner backend", () => {
  assert.equal(validateExecutionProfile("github-hosted-ephemeral"), "github-hosted-ephemeral");
  for (const value of ["persistent-vm", "../runner", "", null]) {
    assert.throws(() => validateExecutionProfile(value));
  }
});

test("validates the machine-readable v1 execution result", () => {
  const sha = "a".repeat(64);
  const result = {
    schemaVersion: 1,
    status: "success",
    taskId: "repository-checks",
    description: "Synthetic repository checks",
    profile: "github-hosted-ephemeral",
    requestedCommitSha: sha,
    checkedOutCommitSha: sha,
    startedAt: "2026-12-14T00:00:00.000Z",
    finishedAt: "2026-12-14T00:01:00.000Z",
    commands: [{
      argv: ["npm", "run", "test"],
      logFile: "command-01.log",
      exitCode: 0,
      logBytes: 128,
      overflow: false
    }]
  };
  assert.equal(validateResult(result), result);
  assert.throws(() => validateResult({ ...result, status: "success", commands: [{ ...result.commands[0], exitCode: 1 }] }));
  assert.throws(() => validateResult({ ...result, requestedCommitSha: "short" }));
  assert.throws(() => validateResult({ ...result, commands: [{ ...result.commands[0], logBytes: 5242881 }] }));
});
