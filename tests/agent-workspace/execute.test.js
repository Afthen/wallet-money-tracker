"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { validateCommitSha, validateExecutionProfile, loadTask } = require("../../scripts/agent-workspace/execute");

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
