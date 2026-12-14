#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const TASKS_PATH = path.join(__dirname, "tasks.json");
const LOG_LIMIT_BYTES = 5 * 1024 * 1024;
const TASK_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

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
  if (!task || !Array.isArray(task.commands) || task.commands.length === 0) {
    throw new Error(`Unknown or invalid task_id: ${taskId}`);
  }
  for (const command of task.commands) {
    if (!Array.isArray(command) || command.length < 2 || command[0] !== "npm" ||
        command[1] !== "run" || command.length !== 3 ||
        !/^[a-z][a-z0-9:_-]*$/.test(command[2])) {
      throw new Error("Task definition contains a command outside the npm-script allowlist.");
    }
  }
  if (typeof task.requiresChromium !== "boolean") {
    throw new Error("Task definition must declare requiresChromium.");
  }
  return task;
}

function runCommand(command, cwd, logPath) {
  return new Promise(resolve => {
    const output = fs.createWriteStream(logPath, { flags: "wx" });
    const child = spawn(command[0], command.slice(1), {
      cwd,
      env: { ...process.env, CI: "true", FORCE_COLOR: "0" },
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let bytes = 0;
    let overflow = false;
    const append = chunk => {
      if (overflow) return;
      const remaining = LOG_LIMIT_BYTES - bytes;
      if (chunk.length > remaining) {
        if (remaining > 0) output.write(chunk.subarray(0, remaining));
        bytes = LOG_LIMIT_BYTES;
        overflow = true;
        child.kill("SIGTERM");
        return;
      }
      bytes += chunk.length;
      output.write(chunk);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", error => {
      output.end();
      resolve({ exitCode: 1, error: error.message, logBytes: bytes, overflow });
    });
    child.on("close", code => {
      output.end(() => resolve({
        exitCode: overflow ? 1 : (code === null ? 1 : code),
        logBytes: bytes,
        overflow
      }));
    });
  });
}

function validateResult(result) {
  if (!result || result.schemaVersion !== 1 || !["success", "failure"].includes(result.status) ||
      typeof result.taskId !== "string" || !TASK_ID_PATTERN.test(result.taskId) ||
      typeof result.description !== "string" || result.profile !== "github-hosted-ephemeral" ||
      !COMMIT_PATTERN.test(result.requestedCommitSha) ||
      !COMMIT_PATTERN.test(result.checkedOutCommitSha) ||
      !Number.isFinite(Date.parse(result.startedAt)) ||
      !Number.isFinite(Date.parse(result.finishedAt)) ||
      !Array.isArray(result.commands)) {
    throw new Error("Execution result does not satisfy the v1 result contract.");
  }
  for (const command of result.commands) {
    if (!command || !Array.isArray(command.argv) || command.argv.length !== 3 ||
        command.argv[0] !== "npm" || command.argv[1] !== "run" ||
        !/^[a-z][a-z0-9:_-]*$/.test(command.argv[2]) ||
        typeof command.logFile !== "string" || !/^command-[0-9]{2}\\.log$/.test(command.logFile) ||
        !Number.isInteger(command.exitCode) ||
        !Number.isInteger(command.logBytes) || command.logBytes < 0 || command.logBytes > LOG_LIMIT_BYTES ||
        typeof command.overflow !== "boolean" ||
        (command.error !== undefined && typeof command.error !== "string")) {
      throw new Error("Execution result contains a command record outside the v1 contract.");
    }
  }
  if (result.status === "success" && result.commands.some(command => command.exitCode !== 0 || command.overflow)) {
    throw new Error("A successful execution cannot contain a failed or overflowed command.");
  }
  return result;
}

async function execute({ taskId, commitSha, profile, cwd, outputDir }) {
  const exactSha = validateCommitSha(commitSha);
  const executionProfile = validateExecutionProfile(profile);
  const task = loadTask(taskId);
  const actualSha = require("node:child_process").execFileSync("git", ["rev-parse", "HEAD"], {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  }).trim().toLowerCase();
  if (actualSha !== exactSha) {
    throw new Error(`Checked-out HEAD ${actualSha} does not equal requested commit ${exactSha}.`);
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const commands = [];
  let status = "success";
  for (let index = 0; index < task.commands.length; index += 1) {
    const command = task.commands[index];
    const logFile = `command-${String(index + 1).padStart(2, "0")}.log`;
    const result = await runCommand(command, cwd, path.join(outputDir, logFile));
    commands.push({ argv: command, logFile, ...result });
    if (result.exitCode !== 0) {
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
    startedAt,
    finishedAt: new Date().toISOString(),
    commands
  });
  fs.writeFileSync(path.join(outputDir, "result.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  return result;
}

module.exports = { validateCommitSha, validateExecutionProfile, loadTask, validateResult, execute };

if (require.main === module) {
  const [taskId, commitSha, profile] = process.argv.slice(2);
  const outputDir = process.env.AGENT_WORKSPACE_OUTPUT;
  if (!outputDir) {
    console.error("AGENT_WORKSPACE_OUTPUT must point to the dedicated artifact directory.");
    process.exit(2);
  }
  execute({ taskId, commitSha, profile, cwd: process.cwd(), outputDir })
    .then(result => {
      console.log(`Level 1 task ${result.taskId}: ${result.status} at ${result.checkedOutCommitSha}`);
      if (result.status !== "success") process.exitCode = 1;
    })
    .catch(error => {
      console.error(error.message);
      process.exitCode = 2;
    });
}
