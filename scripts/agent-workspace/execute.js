#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");

const TASKS_PATH = path.join(__dirname, "tasks.json");
const LOG_LIMIT_BYTES = 5 * 1024 * 1024;
const TASK_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const SCRIPT_PATTERN = /^[a-z][a-z0-9:_-]*$/;

function validateCommitSha(value) {
  if (typeof value !== "string" || !COMMIT_PATTERN.test(value)) {
    throw new Error("commit_sha must be an exact 40- or 64-character hexadecimal commit SHA.");
  }
  return value.toLowerCase();
}

function validateExecutionProfile(value) {
  if (value !== "github-hosted-ephemeral") {
    throw new Error("execution_profile must be github-hosted-ephemeral.");
  }
  return value;
}

function loadTask(taskId, definitions = JSON.parse(fs.readFileSync(TASKS_PATH, "utf8"))) {
  if (typeof taskId !== "string" || !TASK_ID_PATTERN.test(taskId)) {
    throw new Error("task_id has an invalid format.");
  }
  const task = definitions.tasks && definitions.tasks[taskId];
  if (!task || !Array.isArray(task.commands) || task.commands.length === 0 ||
      typeof task.requiresChromium !== "boolean") {
    throw new Error("Unknown or invalid task_id: " + taskId);
  }
  for (const command of task.commands) {
    if (!command || !Array.isArray(command.argv) || command.argv.length !== 3 ||
        command.argv[0] !== "npm" || command.argv[1] !== "run" ||
        typeof command.argv[2] !== "string" || !SCRIPT_PATTERN.test(command.argv[2]) ||
        !Number.isInteger(command.timeoutSeconds) || command.timeoutSeconds < 1 ||
        command.timeoutSeconds > 1800) {
      throw new Error("Task definition contains a command or timeout outside the allowlist.");
    }
  }
  return task;
}

function taskEnvironment() {
  const env = {
    CI: "true",
    FORCE_COLOR: "0",
    PATH: process.env.PATH || "/usr/bin:/bin",
    HOME: process.env.HOME || "/tmp",
    TMPDIR: process.env.RUNNER_TEMP || "/tmp"
  };
  if (process.env.LANG) env.LANG = process.env.LANG;
  return env;
}

function killProcessGroup(child, signal) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try { child.kill(signal); } catch {}
  }
}

function runCommand(command, cwd, logPath) {
  return new Promise(resolve => {
    const output = fs.createWriteStream(logPath, { flags: "wx" });
    const started = Date.now();
    const argv = command.argv;
    const timeoutMs = command.timeoutSeconds * 1000;
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: taskEnvironment(),
      shell: false,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let bytes = 0;
    let overflow = false;
    let timedOut = false;
    let settled = false;
    let killTimer = null;
    const timeout = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child, "SIGTERM");
      killTimer = setTimeout(() => killProcessGroup(child, "SIGKILL"), 5000);
    }, timeoutMs);
    const append = chunk => {
      if (overflow) return;
      const remaining = LOG_LIMIT_BYTES - bytes;
      if (chunk.length > remaining) {
        if (remaining > 0) output.write(chunk.subarray(0, remaining));
        bytes = LOG_LIMIT_BYTES;
        overflow = true;
        killProcessGroup(child, "SIGTERM");
        return;
      }
      bytes += chunk.length;
      output.write(chunk);
    };
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      output.end(() => resolve({
        ...result,
        logBytes: bytes,
        overflow,
        timedOut,
        durationMs: Date.now() - started
      }));
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", error => finish({ exitCode: 1, error: error.message }));
    child.on("close", code => finish({
      exitCode: overflow || timedOut || code === null ? 1 : code
    }));
  });
}

function validateResult(result) {
  if (!result || result.schemaVersion !== 1 ||
      !["success", "failure"].includes(result.status) ||
      typeof result.taskId !== "string" || !TASK_ID_PATTERN.test(result.taskId) ||
      typeof result.description !== "string" || result.profile !== "github-hosted-ephemeral" ||
      !COMMIT_PATTERN.test(result.requestedCommitSha) ||
      !COMMIT_PATTERN.test(result.checkedOutCommitSha) ||
      !Number.isFinite(Date.parse(result.startedAt)) ||
      !Number.isFinite(Date.parse(result.finishedAt)) ||
      !Number.isInteger(result.durationMs) || result.durationMs < 0 ||
      !Array.isArray(result.commands) || !result.runner ||
      typeof result.runner.os !== "string" || typeof result.runner.nodeVersion !== "string") {
    throw new Error("Execution result does not satisfy the v1 result contract.");
  }
  for (const command of result.commands) {
    if (!command || typeof command.id !== "string" ||
        !Array.isArray(command.argv) || command.argv.length !== 3 ||
        command.argv[0] !== "npm" || command.argv[1] !== "run" ||
        !SCRIPT_PATTERN.test(command.argv[2]) ||
        typeof command.logFile !== "string" || !/^command-[0-9]{2}\.log$/.test(command.logFile) ||
        !Number.isInteger(command.exitCode) ||
        !Number.isInteger(command.logBytes) || command.logBytes < 0 ||
        command.logBytes > LOG_LIMIT_BYTES ||
        !Number.isInteger(command.durationMs) || command.durationMs < 0 ||
        typeof command.overflow !== "boolean" || typeof command.timedOut !== "boolean" ||
        (command.error !== undefined && typeof command.error !== "string")) {
      throw new Error("Execution result contains a command record outside the v1 contract.");
    }
  }
  if (result.status === "success" && result.commands.some(command =>
    command.exitCode !== 0 || command.overflow || command.timedOut)) {
    throw new Error("A successful execution cannot contain a failed, timed-out, or overflowed command.");
  }
  return result;
}

async function execute({ taskId, commitSha, profile, cwd, outputDir }) {
  const exactSha = validateCommitSha(commitSha);
  const executionProfile = validateExecutionProfile(profile);
  const task = loadTask(taskId);
  const actualSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  }).trim().toLowerCase();
  if (actualSha !== exactSha) {
    throw new Error("Checked-out HEAD does not equal the requested commit SHA.");
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const commands = [];
  let status = "success";
  for (let index = 0; index < task.commands.length; index += 1) {
    const command = task.commands[index];
    const logFile = "command-" + String(index + 1).padStart(2, "0") + ".log";
    const result = await runCommand(command, cwd, path.join(outputDir, logFile));
    commands.push({ id: command.id, argv: command.argv, logFile, ...result });
    if (result.exitCode !== 0 || result.overflow || result.timedOut) {
      status = "failure";
      break;
    }
  }

  const result = validateResult({
    schemaVersion: 1,
    status,
    taskId,
    description: task.description,
    profile: executionProfile,
    requestedCommitSha: exactSha,
    checkedOutCommitSha: actualSha,
    runner: { os: process.platform, nodeVersion: process.version },
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    commands
  });
  fs.writeFileSync(path.join(outputDir, "result.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  return result;
}

module.exports = {
  validateCommitSha, validateExecutionProfile, loadTask, taskEnvironment,
  runCommand, validateResult, execute
};

if (require.main === module) {
  const [taskId, commitSha, profile] = process.argv.slice(2);
  const outputDir = process.env.AGENT_WORKSPACE_OUTPUT;
  if (!outputDir) {
    console.error("AGENT_WORKSPACE_OUTPUT must point to the dedicated artifact directory.");
    process.exit(2);
  }
  execute({ taskId, commitSha, profile, cwd: process.cwd(), outputDir })
    .then(result => {
      console.log("Level 1 task " + result.taskId + ": " + result.status + " at " + result.checkedOutCommitSha);
      if (result.status !== "success") process.exitCode = 1;
    })
    .catch(error => {
      console.error(error.message);
      process.exit(2);
    });
}
