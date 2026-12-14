"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  validateCommitSha, validateExecutionProfile, loadTask, validateResult,
  taskEnvironment, runCommand
} = require("../../scripts/agent-workspace/execute-runtime");

test("accepts exact SHA-1 and SHA-256 commit identifiers", () => {
  assert.equal(validateCommitSha("a".repeat(40)), "a".repeat(40));
  assert.equal(validateCommitSha("B".repeat(64)), "b".repeat(64));
});

test("rejects abbreviated, malformed, and injected commit identifiers", () => {
  for (const value of ["", "a".repeat(39), "a".repeat(41), "g".repeat(40), "a".repeat(40) + "; echo bad", null, 42]) {
    assert.throws(() => validateCommitSha(value));
  }
});

test("loads only declared task identifiers, scripts, and bounded timeouts", () => {
  const definitions = { tasks: {
    safe: { description: "safe", requiresChromium: false, commands: [
      { id: "unit", argv: ["npm", "run", "test"], timeoutSeconds: 30 }
    ] }
  }};
  assert.equal(loadTask("safe", definitions).commands[0].argv[2], "test");
  for (const value of ["../safe", "safe;whoami", "", "unknown"]) assert.throws(() => loadTask(value, definitions));
  for (const command of [
    { id: "bad", argv: ["bash", "-c", "echo pwned"], timeoutSeconds: 30 },
    { id: "bad", argv: ["npm", "run", "test; echo pwned"], timeoutSeconds: 30 },
    { id: "bad", argv: ["npm", "run", "test"], timeoutSeconds: 0 },
    { id: "bad", argv: ["npm", "run", "test"], timeoutSeconds: 1801 }
  ]) assert.throws(() => loadTask("hostile", { tasks: { hostile: { description: "bad", requiresChromium: false, commands: [command] } } }));
});

test("accepts only the declared ephemeral runner backend", () => {
  assert.equal(validateExecutionProfile("github-hosted-ephemeral"), "github-hosted-ephemeral");
  for (const value of ["persistent-vm", "../runner", "", null]) assert.throws(() => validateExecutionProfile(value));
});

test("subprocess environment excludes GitHub and Actions credentials", () => {
  const previous = { PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_TOKEN: process.env.GITHUB_TOKEN, ACTIONS_RUNTIME_TOKEN: process.env.ACTIONS_RUNTIME_TOKEN };
  process.env.GITHUB_TOKEN = "must-not-pass";
  process.env.ACTIONS_RUNTIME_TOKEN = "must-not-pass";
  const env = taskEnvironment();
  assert.equal(env.CI, "true");
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.ACTIONS_RUNTIME_TOKEN, undefined);
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test("times out a child process and reports bounded execution metadata", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-workspace-timeout-"));
  const log = path.join(dir, "timeout.log");
  const result = await runCommand({
    argv: [process.execPath, "-e", "setTimeout(() => {}, 5000)"],
    timeoutSeconds: 1
  }, process.cwd(), log);
  assert.equal(result.timedOut, true);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.overflow, false);
  assert.ok(result.durationMs >= 900 && result.durationMs < 5000);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("validates the machine-readable v1 execution result", () => {
  const sha = "a".repeat(64);
  const result = {
    schemaVersion: 1, status: "success", taskId: "repository-checks",
    description: "Synthetic repository checks", profile: "github-hosted-ephemeral",
    requestedCommitSha: sha, checkedOutCommitSha: sha,
    runner: { os: "linux", nodeVersion: "v22" },
    startedAt: "2026-12-14T00:00:00.000Z", finishedAt: "2026-12-14T00:01:00.000Z",
    durationMs: 60000,
    commands: [{ id: "unit", argv: ["npm", "run", "test"], logFile: "command-01.log",
      exitCode: 0, logBytes: 128, overflow: false, timedOut: false, durationMs: 1000 }]
  };
  assert.equal(validateResult(result), result);
  assert.throws(() => validateResult({ ...result, commands: [{ ...result.commands[0], logFile: "bad.log" }] }));
  assert.throws(() => validateResult({ ...result, commands: [{ ...result.commands[0], timedOut: true }] }));
  assert.throws(() => validateResult({ ...result, commands: [{ ...result.commands[0], logBytes: 5242881 }] }));
});
