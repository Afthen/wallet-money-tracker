#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");
const { validateFilePath } = require("./request");

const TASKS_PATH = path.join(__dirname, "tasks.json");
const LOG_LIMIT_BYTES = 5 * 1024 * 1024;
const PATCH_LIMIT_BYTES = 2 * 1024 * 1024;
const EVIDENCE_LIMIT_BYTES = 40 * 1024 * 1024;
const EVIDENCE_LIMIT_FILES = 100;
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
  if (typeof taskId !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(taskId)) {
    throw new Error("task_id has an invalid format.");
  }
  const task = definitions.tasks && definitions.tasks[taskId];
  if (!task || typeof task.description !== "string" ||
      typeof task.requiresChromium !== "boolean" ||
      !Array.isArray(task.commands) || task.commands.length === 0 ||
      !Array.isArray(task.evidencePaths)) {
    throw new Error("Unknown or invalid task_id: " + taskId);
  }
  for (const command of task.commands) {
    if (!command || typeof command.id !== "string" ||
        !/^[a-z][a-z0-9-]{0,63}$/.test(command.id) ||
        !Array.isArray(command.argv) || command.argv.length !== 3 ||
        command.argv[0] !== "npm" || command.argv[1] !== "run" ||
        typeof command.argv[2] !== "string" || !SCRIPT_PATTERN.test(command.argv[2]) ||
        !Number.isInteger(command.timeoutSeconds) || command.timeoutSeconds < 1 ||
        command.timeoutSeconds > 1800) {
      throw new Error("Task definition contains a command or timeout outside the allowlist.");
    }
  }
  for (const evidencePath of task.evidencePaths) {
    if (typeof evidencePath !== "string" || !evidencePath.startsWith("artifacts/")) {
      throw new Error("Task evidence path must be inside artifacts/.");
    }
  }
  return task;
}

function taskEnvironment() {
  const temp = process.env.RUNNER_TEMP || os.tmpdir();
  const env = {
    CI: "true",
    FORCE_COLOR: "0",
    PATH: process.env.PATH || "/usr/bin:/bin",
    HOME: temp,
    TMPDIR: temp,
    RUNNER_TEMP: temp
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
    const child = spawn(command.argv[0], command.argv.slice(1), {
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
    }, command.timeoutSeconds * 1000);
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
      !["success", "failure", "not_started", "rejected"].includes(result.status) ||
      !Array.isArray(result.commands) || !Array.isArray(result.changedPaths) ||
      !Array.isArray(result.artifacts) || !Array.isArray(result.errors) ||
      !Array.isArray(result.limitations) ||
      typeof result.startedAt !== "string" || !Number.isFinite(Date.parse(result.startedAt)) ||
      (result.finishedAt !== null && !Number.isFinite(Date.parse(result.finishedAt))) ||
      !Number.isInteger(result.durationMs) || result.durationMs < 0) {
    throw new Error("Execution result does not satisfy the v1 result contract.");
  }
  if (result.requestedCommitSha !== null && !COMMIT_PATTERN.test(result.requestedCommitSha)) {
    throw new Error("Execution result has an invalid requested commit SHA.");
  }
  if (result.checkedOutCommitSha !== null && !COMMIT_PATTERN.test(result.checkedOutCommitSha)) {
    throw new Error("Execution result has an invalid checked-out commit SHA.");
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

function collectChangedPaths(workspace) {
  const raw = execFileSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"], {
    cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  });
  const paths = [];
  for (const entry of raw.split("\0")) {
    if (!entry) continue;
    const filePath = entry.slice(3);
    if (!filePath) continue;
    paths.push(validateFilePath(filePath));
  }
  return [...new Set(paths)].sort();
}

function copyEvidence(workspace, outputDir, directories) {
  const root = path.resolve(workspace);
  const destinationRoot = path.join(outputDir, "evidence");
  let fileCount = 0;
  let totalBytes = 0;
  const copied = [];
  function walk(source, relative) {
    const stat = fs.lstatSync(source);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(source).sort()) {
        walk(path.join(source, name), path.posix.join(relative, name));
      }
      return;
    }
    if (!stat.isFile()) return;
    fileCount += 1;
    totalBytes += stat.size;
    if (fileCount > EVIDENCE_LIMIT_FILES || totalBytes > EVIDENCE_LIMIT_BYTES) {
      throw new Error("Evidence exceeds 100 files or 40 MiB.");
    }
    const target = path.join(destinationRoot, ...relative.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    copied.push("evidence/" + relative);
  }
  for (const directory of directories) {
    const source = path.resolve(root, directory);
    const relative = path.relative(root, source);
    if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error("Evidence path escaped the workspace.");
    }
    if (fs.existsSync(source)) walk(source, directory);
  }
  return copied;
}

async function execute({
  requestPath = process.env.AGENT_WORKSPACE_REQUEST,
  workspace = process.env.AGENT_WORKSPACE_DIR,
  outputDir = process.env.AGENT_WORKSPACE_OUTPUT,
  controllerSha = process.env.CONTROLLER_SHA || null,
  taskDefinitions
} = {}) {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const commands = [];
  const changedPaths = [];
  const artifacts = [];
  const errors = [];
  let request = null;
  let checkedOutCommitSha = null;
  try {
    if (!requestPath || !workspace || !outputDir) {
      throw new Error("AGENT_WORKSPACE_REQUEST, AGENT_WORKSPACE_DIR, and AGENT_WORKSPACE_OUTPUT are required.");
    }
    fs.mkdirSync(outputDir, { recursive: true });
    request = JSON.parse(fs.readFileSync(requestPath, "utf8"));
    const requestedSha = validateCommitSha(request.commitSha);
    validateExecutionProfile(request.executionProfile);
    const task = loadTask(request.taskId, taskDefinitions);
    checkedOutCommitSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
    }).trim().toLowerCase();
    if (checkedOutCommitSha !== requestedSha) {
      throw new Error("Checked-out HEAD does not equal the requested commit SHA.");
    }
    const prepared = JSON.parse(fs.readFileSync(path.join(outputDir, "prepared.json"), "utf8"));
    const requestedPaths = request.files.map(file => file.path);
    if (prepared.requestId !== request.requestId ||
        prepared.commitSha !== request.commitSha ||
        JSON.stringify(prepared.changedPaths) !== JSON.stringify(requestedPaths)) {
      throw new Error("Prepared file inventory does not match the validated request.");
    }
    const actualChangedPaths = collectChangedPaths(workspace);
    changedPaths.push(...actualChangedPaths);
    for (let index = 0; index < task.commands.length; index += 1) {
      const command = task.commands[index];
      const logFile = "command-" + String(index + 1).padStart(2, "0") + ".log";
      const outcome = await runCommand(command, workspace, path.join(outputDir, logFile));
      commands.push({ id: command.id, argv: command.argv, logFile, ...outcome });
      artifacts.push(logFile);
      if (outcome.exitCode !== 0 || outcome.overflow || outcome.timedOut) {
        errors.push("command failed: " + command.id);
        break;
      }
    }
    const finalChangedPaths = collectChangedPaths(workspace);
    changedPaths.splice(0, changedPaths.length, ...finalChangedPaths);
    let patch = "";
    if (changedPaths.length) {
      const pathspecs = changedPaths.map(filePath => ":(literal)" + filePath);
      execFileSync("git", ["add", "-A", "--", ...pathspecs], {
        cwd: workspace, stdio: ["ignore", "pipe", "pipe"]
      });
      patch = execFileSync("git", [
        "diff", "--cached", "--binary", "--no-ext-diff", "HEAD", "--", ...pathspecs
      ], { cwd: workspace, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    }
    if (Buffer.byteLength(patch, "utf8") > PATCH_LIMIT_BYTES) {
      throw new Error("Workspace patch exceeds 2 MiB.");
    }
    fs.writeFileSync(path.join(outputDir, "workspace.patch"), patch);
    artifacts.push("workspace.patch");
    artifacts.push(...copyEvidence(workspace, outputDir, task.evidencePaths));
    const result = validateResult({
      schemaVersion: 1,
      status: errors.length ? "failure" : "success",
      requestId: request.requestId,
      taskId: request.taskId,
      description: task.description,
      profile: request.executionProfile,
      requestedCommitSha: request.commitSha,
      checkedOutCommitSha,
      controllerCommitSha: controllerSha,
      runner: { os: process.env.RUNNER_OS || process.platform, nodeVersion: process.version },
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      commands,
      changedPaths,
      patchFile: "workspace.patch",
      artifacts: [...new Set(artifacts)],
      errors,
      limitations: [
        "Runner filesystem is ephemeral; only returned artifacts persist.",
        "Task subprocesses receive no GitHub token, Actions runtime token, or repository write credential.",
        "The returned patch includes only allowlisted changed source paths; task evidence is returned separately."
      ]
    });
    fs.writeFileSync(path.join(outputDir, "result.json"), JSON.stringify(result, null, 2) + "\n");
    return result;
  } catch (error) {
    errors.push(String(error.message || error).slice(0, 1000));
    const result = {
      schemaVersion: 1,
      status: "failure",
      requestId: request && request.requestId || null,
      taskId: request && request.taskId || null,
      description: request && request.taskId || "Workspace execution failed",
      profile: request && request.executionProfile || "github-hosted-ephemeral",
      requestedCommitSha: request && request.commitSha || null,
      checkedOutCommitSha,
      controllerCommitSha: controllerSha,
      runner: { os: process.env.RUNNER_OS || process.platform, nodeVersion: process.version },
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      commands,
      changedPaths,
      patchFile: null,
      artifacts,
      errors,
      limitations: ["Execution failed; inspect the bounded logs and workflow step outcomes."]
    };
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, "result.json"), JSON.stringify(result, null, 2) + "\n");
    return result;
  }
}

module.exports = {
  validateCommitSha, validateExecutionProfile, loadTask, taskEnvironment,
  runCommand, validateResult, collectChangedPaths, copyEvidence, execute
};

if (require.main === module) {
  execute().then(result => {
    process.stdout.write("Level 1 task " + result.taskId + ": " + result.status + " at " + (result.checkedOutCommitSha || "no checkout") + "\n");
    if (result.status !== "success") process.exitCode = 1;
  }).catch(error => {
    process.stderr.write((error.stack || error.message) + "\n");
    process.exitCode = 2;
  });
}
