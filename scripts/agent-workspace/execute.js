#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { validateFilePath, normalizeExecution } = require("./request");
const { validateEventMetadata } = require("../agent-event-metadata");
const { isTaskProfileId, isHexSha, isScriptIdentifier, isCommandLogFilename, isPosixRelativePath } = require("../structured-text");

const TASKS_PATH = path.join(__dirname, "tasks.json");
const LOG_LIMIT_BYTES = 5 * 1024 * 1024;
const PATCH_LIMIT_BYTES = 2 * 1024 * 1024;
const EVIDENCE_FILE_LIMIT = 100;
const EVIDENCE_BYTE_LIMIT = 40 * 1024 * 1024;

function validateCommitSha(value) {
  if (typeof value !== "string" || !isHexSha(value.toLowerCase())) {
    throw new Error("commitSha must be an exact 40- or 64-character hexadecimal commit SHA.");
  }
  return value.toLowerCase();
}

function validateExecutionProfile(value) {
  if (value !== "github-hosted-ephemeral") throw new Error("Unsupported execution profile.");
  return value;
}

function loadTask(taskId, definitions = JSON.parse(fs.readFileSync(TASKS_PATH, "utf8"))) {
  if (!isTaskProfileId(taskId)) throw new Error("Invalid task identifier.");
  const task = definitions.tasks && definitions.tasks[taskId];
  if (!task || !Array.isArray(task.commands) || task.commands.length === 0 ||
      typeof task.requiresChromium !== "boolean" || !Array.isArray(task.evidencePaths) || !Array.isArray(task.outputPaths)) {
    throw new Error("Unknown or malformed registered task.");
  }
  for (const command of task.commands) {
    if (!command || !isTaskProfileId(command.id) ||
        !Array.isArray(command.argv) || command.argv.length !== 3 ||
        command.argv[0] !== "npm" || command.argv[1] !== "run" ||
        !isScriptIdentifier(command.argv[2]) ||
        !Number.isInteger(command.timeoutSeconds) || command.timeoutSeconds < 1 ||
        command.timeoutSeconds > 1800) {
      throw new Error("Registered task contains a command or timeout outside the execution contract.");
    }
  }
  for (const outputPath of task.outputPaths) validateFilePath(outputPath,{allowGenerated:true});
  if (new Set(task.outputPaths).size !== task.outputPaths.length) throw new Error("Registered task contains duplicate output paths.");
  for (const evidencePath of task.evidencePaths) {
    if (!isPosixRelativePath(evidencePath, 1024)) {
      throw new Error("Registered task contains an unsafe evidence path.");
    }
  }
  return task;
}

function taskEnvironment(taskId = null) {
  const env = {
    CI: "true",
    AGENT_WORKSPACE_TASK: "true",
    FORCE_COLOR: "0",
    PATH: process.env.PATH || "/usr/bin:/bin",
    HOME: process.env.RUNNER_TEMP || "/tmp",
    TMPDIR: process.env.RUNNER_TEMP || "/tmp",
    RUNNER_TEMP: process.env.RUNNER_TEMP || "/tmp",
    npm_config_cache: path.join(process.env.HOME || "/home/runner", ".npm"),
    PLAYWRIGHT_BROWSERS_PATH: path.join(process.env.HOME || "/home/runner", ".cache", "ms-playwright")
  };
  if (taskId !== null) {
    if (!isTaskProfileId(taskId)) throw new Error("task environment requires a valid registered task identifier.");
    env.AGENT_WORKSPACE_TASK_ID = taskId;
  }
  if (process.env.LANG) env.LANG = process.env.LANG;
  return env;
}

function killProcessGroup(child, signal) {
  if (!child.pid) return;
  try { process.kill(-child.pid, signal); }
  catch { try { child.kill(signal); } catch {} }
}

function runCommand(command, cwd, logPath, maxLogBytes = LOG_LIMIT_BYTES, taskId = null) {
  return new Promise(resolve => {
    const output = fs.createWriteStream(logPath, { flags: "wx" });
    const started = Date.now();
    const child = spawn(command.argv[0], command.argv.slice(1), {
      cwd,
      env: taskEnvironment(taskId),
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
      const remaining = maxLogBytes - bytes;
      if (chunk.length > remaining) {
        if (remaining > 0) output.write(chunk.subarray(0, remaining));
        bytes = maxLogBytes;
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

function copyEvidence(workspace, outputDir, directories) {
  const root = path.resolve(workspace);
  const destination = path.join(outputDir, "evidence");
  let count = 0;
  let totalBytes = 0;
  const copied = [];
  function walk(source, relative) {
    const stat = fs.lstatSync(source);
    if (stat.isSymbolicLink()) return;
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(source).sort()) walk(path.join(source, name), path.posix.join(relative, name));
      return;
    }
    if (!stat.isFile()) return;
    count += 1;
    totalBytes += stat.size;
    if (count > EVIDENCE_FILE_LIMIT || totalBytes > EVIDENCE_BYTE_LIMIT) {
      throw new Error("Evidence exceeds the 100-file or 40-MiB collection limit.");
    }
    const target = path.join(destination, ...relative.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    copied.push("evidence/" + relative);
  }
  for (const directory of directories) {
    const source = path.resolve(root, directory);
    const relative = path.relative(root, source);
    if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error("Evidence path escaped the checked-out workspace.");
    }
    let current = root;
    for (const segment of directory.split("/")) {
      current = path.join(current, segment);
      if (!fs.existsSync(current)) break;
      if (fs.lstatSync(current).isSymbolicLink()) {
        throw new Error("Evidence path contains a symbolic link: " + directory);
      }
    }
    if (fs.existsSync(source)) walk(source, directory);
  }
  return copied;
}

function lstatIfPresent(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
}

function collectPatch(workspace, outputDir, requestedPaths, outputPaths = []) {
  const allowedPaths = [...new Set([...requestedPaths, ...outputPaths])];
  for (const filePath of allowedPaths) validateFilePath(filePath,{allowGenerated:true});
  let patch = "";
  let changedPaths = [];
  const root = path.resolve(workspace);
  for (const filePath of allowedPaths) {
    const target = path.resolve(root, ...filePath.split("/"));
    const relative = path.relative(root, target);
    if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error("Returned patch path escaped the checked-out workspace.");
    }
    let current = root;
    const segments = filePath.split("/");
    for (let index = 0; index < segments.length; index += 1) {
      current = path.join(current, segments[index]);
      const stat = lstatIfPresent(current);
      if (!stat) break;
      if (stat.isSymbolicLink()) throw new Error("Returned patch path contains a symbolic link: " + filePath);
      if (index < segments.length - 1 && !stat.isDirectory()) {
        throw new Error("Returned patch path contains a non-directory parent: " + filePath);
      }
      if (index === segments.length - 1 && !stat.isFile()) {
        throw new Error("Returned patch target is not a regular file: " + filePath);
      }
    }
  }
  const pathspecs = allowedPaths.map(filePath => ":(literal)" + filePath);
  if (pathspecs.length) {
    execFileSync("git", ["add", "-A", "--", ...pathspecs], {
      cwd: workspace, stdio: ["ignore", "pipe", "pipe"]
    });
    const names = execFileSync("git", ["diff", "--cached", "--name-only", "-z", "--no-ext-diff", "HEAD", "--", ...pathspecs], {
      cwd: workspace, encoding: "utf8", maxBuffer: 1024 * 1024
    });
    changedPaths = names.split("\0").filter(Boolean).sort();
    patch = execFileSync("git", ["diff", "--cached", "--binary", "--no-ext-diff", "HEAD", "--", ...pathspecs], {
      cwd: workspace, encoding: "utf8", maxBuffer: PATCH_LIMIT_BYTES + 1
    });
  }
  if (Buffer.byteLength(patch, "utf8") > PATCH_LIMIT_BYTES) throw new Error("Returned patch exceeds 2 MiB.");
  const candidateTreeSha = execFileSync("git", ["write-tree"], {
    cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
  }).trim().toLowerCase();
  fs.writeFileSync(path.join(outputDir, "workspace.patch"), patch, { flag: "wx" });
  return { patchFile: "workspace.patch", changedPaths, candidateTreeSha };
}

function validateResult(result) {
  if (result && result.execution) validateEventMetadata(result.execution, { requireRunIdField: true });
  if (!result || result.schemaVersion !== 1 ||
      !["success", "failure"].includes(result.status) ||
      typeof result.requestId !== "string" || typeof result.taskId !== "string" ||
      !Object.hasOwn(result, "candidateTreeSha") ||
      !isTaskProfileId(result.taskId) ||
      result.executionProfile !== "github-hosted-ephemeral" ||
      !isHexSha(typeof result.requestedCommitSha === "string" ? result.requestedCommitSha.toLowerCase() : result.requestedCommitSha) ||
      !isHexSha(typeof result.checkedOutCommitSha === "string" ? result.checkedOutCommitSha.toLowerCase() : result.checkedOutCommitSha) ||
      !result.execution || result.execution.taskId!==result.taskId || typeof result.execution.executionId!=="string" ||
      typeof result.execution.eventId!=="string" ||
      !Number.isFinite(Date.parse(result.startedAt)) ||
      !Number.isFinite(Date.parse(result.finishedAt)) ||
      !Number.isInteger(result.durationMs) || result.durationMs < 0 ||
      !Array.isArray(result.commands) || !Array.isArray(result.changedPaths) ||
      !Array.isArray(result.artifacts) || !Array.isArray(result.errors) ||
      !Array.isArray(result.limitations) || !result.runner ||
      typeof result.runner.os !== "string" || typeof result.runner.nodeVersion !== "string") {
    throw new Error("Execution result does not satisfy the v1 result contract.");
  }
  for (const command of result.commands) {
    if (!command || !isTaskProfileId(command.id) ||
        !Array.isArray(command.argv) || command.argv.length !== 3 ||
        command.argv[0] !== "npm" || command.argv[1] !== "run" ||
        !isScriptIdentifier(command.argv[2]) ||
        !isCommandLogFilename(command.logFile) ||
        !Number.isInteger(command.exitCode) ||
        !Number.isInteger(command.logBytes) || command.logBytes < 0 || command.logBytes > LOG_LIMIT_BYTES ||
        !Number.isInteger(command.durationMs) || command.durationMs < 0 ||
        typeof command.overflow !== "boolean" || typeof command.timedOut !== "boolean") {
      throw new Error("Execution result contains a command record outside the v1 contract.");
    }
  }
  if (result.status === "success" && !isHexSha(typeof result.candidateTreeSha === "string" ? result.candidateTreeSha.toLowerCase() : result.candidateTreeSha)) {
    throw new Error("A successful result must include the exact candidate tree SHA.");
  }
  if (result.status === "failure" && result.candidateTreeSha !== null &&
      !isHexSha(typeof result.candidateTreeSha === "string" ? result.candidateTreeSha.toLowerCase() : result.candidateTreeSha)) {
    throw new Error("A failed result candidateTreeSha must be null or an exact tree SHA.");
  }
  if (result.status === "success" && result.commands.some(command =>
    command.exitCode !== 0 || command.overflow || command.timedOut)) {
    throw new Error("A successful result cannot contain a failed, timed-out, or overflowed command.");
  }
  return result;
}

async function execute({ requestPath, workspace, outputDir, controllerSha }) {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const commands = [];
  const errors = [];
  let request = null;
  let checkedOutCommitSha = null;
  let candidateTreeSha = null;
  let changedPaths = [];
  let artifacts = [];
  let task = null;
  try {
    request = JSON.parse(fs.readFileSync(requestPath, "utf8"));
    const requestedCommitSha = validateCommitSha(request.commitSha);
    validateExecutionProfile(request.executionProfile);
    task = loadTask(request.taskId);
    const execution = request.execution || normalizeExecution(undefined, request.taskId);
    request.execution = execution;
    validateEventMetadata(execution, { requireRunIdField: true });
    if (!execution || execution.taskId !== request.taskId || !Number.isInteger(execution.iteration) ||
        !Number.isInteger(execution.maxIterations) || execution.iteration < 1 ||
        execution.iteration > execution.maxIterations || !Number.isInteger(execution.timeBudgetSeconds) ||
        !Number.isInteger(execution.outputBudgetBytes) || !Number.isInteger(execution.fileBudget)) {
      throw new Error("Validated request is missing bounded execution identity and iteration metadata.");
    }
    const reservedFileCount = new Set([
      ...(Array.isArray(request.files) ? request.files.map(file => file.path) : []),
      ...task.outputPaths
    ]).size;
    if (reservedFileCount > execution.fileBudget) {
      throw new Error("Requested changes and registered outputs exceed the declared file budget.");
    }
    const deadline = Date.now() + execution.timeBudgetSeconds * 1000;
    let totalLogBytes = 0;
    checkedOutCommitSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
    }).trim().toLowerCase();
    if (checkedOutCommitSha !== requestedCommitSha) {
      throw new Error("Checked-out HEAD does not equal the exact requested commit SHA.");
    }
    const prepared = JSON.parse(fs.readFileSync(path.join(outputDir, "prepared.json"), "utf8"));
    const expectedPaths = (request.files || []).map(file => file.path);
    if (prepared.requestId !== request.requestId || prepared.commitSha !== request.commitSha ||
        JSON.stringify(prepared.changedPaths) !== JSON.stringify(expectedPaths)) {
      throw new Error("Prepared file inventory does not match the validated request.");
    }
    const requestedPaths = prepared.changedPaths;
    for (let index = 0; index < task.commands.length; index += 1) {
      const command = task.commands[index];
      const logFile = "command-" + String(index + 1).padStart(2, "0") + ".log";
      const remainingMs = deadline - Date.now();
      const remainingOutputBytes = execution.outputBudgetBytes - totalLogBytes;
      if (remainingMs <= 0) {
        errors.push("Execution time budget exhausted before command: " + command.id);
        break;
      }
      if (remainingOutputBytes <= 0) {
        errors.push("Execution output budget exhausted before command: " + command.id);
        break;
      }
      const boundedCommand = {
        ...command,
        timeoutSeconds: Math.min(command.timeoutSeconds, Math.max(1, Math.ceil(remainingMs / 1000)))
      };
      const outcome = await runCommand(
        boundedCommand,
        workspace,
        path.join(outputDir, logFile),
        Math.min(LOG_LIMIT_BYTES, remainingOutputBytes),
        request.taskId
      );
      totalLogBytes += outcome.logBytes;
      commands.push({
        id: command.id,
        argv: command.argv,
        logFile,
        ...outcome
      });
      artifacts.push(logFile);
      if (outcome.exitCode !== 0 || outcome.overflow || outcome.timedOut) {
        errors.push("Registered command failed: " + command.id);
        break;
      }
    }
    const collected = collectPatch(workspace, outputDir, requestedPaths, task.outputPaths);
    changedPaths = collected.changedPaths;
    const patchFile = collected.patchFile;
    candidateTreeSha = collected.candidateTreeSha;
    artifacts.push(patchFile);
    artifacts.push(...copyEvidence(workspace, outputDir, task.evidencePaths));
    const result = validateResult({
      schemaVersion: 1,
      status: errors.length ? "failure" : "success",
      requestId: request.requestId,
      taskId: request.taskId,
      executionProfile: request.executionProfile,
      execution,
      requestedCommitSha: request.commitSha,
      checkedOutCommitSha,
      candidateTreeSha,
      controllerCommitSha: controllerSha || null,
      runner: { os: process.env.RUNNER_OS || process.platform, nodeVersion: process.version },
      startedAt,
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      commands,
      changedPaths,
      patchFile,
      artifacts: [...new Set(artifacts)],
      errors,
      limitations: [
        "The hosted runner is ephemeral; only uploaded artifacts persist.",
        "Task subprocesses receive no GitHub token, Actions runtime token, or repository write credential.",
        "Only requested source paths and task-declared generated outputs are returned as a Git patch; task-declared evidence is returned separately."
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
      executionProfile: request && request.executionProfile || null,
      execution: request && request.execution || null,
      requestedCommitSha: request && request.commitSha || null,
      checkedOutCommitSha,
      candidateTreeSha,
      controllerCommitSha: controllerSha || null,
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
  runCommand, copyEvidence, collectPatch, validateResult, execute
};

if (require.main === module) {
  const env = process.env;
  execute({
    requestPath: env.AGENT_WORKSPACE_REQUEST,
    workspace: env.AGENT_WORKSPACE_DIR,
    outputDir: env.AGENT_WORKSPACE_OUTPUT,
    controllerSha: env.CONTROLLER_SHA
  }).then(result => {
    console.log("Level 1 task " + result.taskId + ": " + result.status);
    if (result.status !== "success") process.exitCode = 1;
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
