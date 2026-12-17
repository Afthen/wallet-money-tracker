"use strict";

const fs = require("node:fs");

function escapeMarkdown(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/([\[\]{}()_*~!])/g, "\\$1")
    .replace(/\r?\n/g, " ")
    .replace(/\x60/g, "\\`");
}

function shortSha(value) {
  return typeof value === "string" && /^[a-f0-9]{40,64}$/i.test(value)
    ? value.slice(0, 12)
    : "unavailable";
}

function issueLink(number, title, repository) {
  const label = "#" + number + " — " + escapeMarkdown(title || "Untitled task");
  if (!Number.isInteger(number) || number < 1 || typeof repository !== "string" ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) return label;
  return "[" + label + "](https://github.com/" + repository + "/issues/" + number + ")";
}

function renderReadyQueue(queue, context = {}) {
  if (!queue || typeof queue !== "object" || Array.isArray(queue) ||
      !Array.isArray(queue.readyCandidates) || !Array.isArray(queue.deferredCandidates) ||
      !Array.isArray(queue.integrationCandidates) || !Array.isArray(queue.heldGates) ||
      typeof queue.ok !== "boolean") {
    throw new TypeError("ready queue input is incomplete or malformed");
  }
  const repository = context.repository || "unknown/unknown";
  const lines = [
    "# Agent ready queue",
    "",
    "> Derived, read-only snapshot of the authoritative GitHub issue DAG. This report is not an ownership grant or source of truth.",
    "",
    "| Audit trigger SHA | Target main | Source audit run |",
    "| --- | --- | --- |",
    "| `" + shortSha(context.triggerSha) + "` | `" + shortSha(queue.targetBranchSha) + "` | " +
      escapeMarkdown(context.sourceRunId || "unknown") + " |",
    "",
    "**AI-agent activation: owner-only.** This workflow does not start, re-trigger, or dispatch an AI agent.",
    "",
    "## Ready tasks (" + queue.readyCandidates.length + ")",
    ""
  ];
  if (queue.readyCandidates.length === 0) lines.push("_No task is currently classified as ready._", "");
  for (const item of queue.readyCandidates) {
    const paths = Array.isArray(item.writeSet) && item.writeSet.length
      ? " — write set: " + item.writeSet.map(path => "`" + escapeMarkdown(path) + "`").join(", ")
      : "";
    lines.push("- " + issueLink(item.issue, item.title, repository) + paths);
  }
  lines.push("", "## Deferred tasks (" + queue.deferredCandidates.length + ")", "");
  if (queue.deferredCandidates.length === 0) lines.push("_No deferred task candidates._", "");
  for (const item of queue.deferredCandidates) {
    lines.push("- " + issueLink(item.issue, item.title, repository));
    for (const reason of Array.isArray(item.reasons) ? item.reasons : []) {
      lines.push("  - " + escapeMarkdown(reason));
    }
  }
  lines.push("", "## Integration candidates (" + queue.integrationCandidates.length + ")", "");
  if (queue.integrationCandidates.length === 0) lines.push("_No integration candidates recorded._", "");
  for (const item of queue.integrationCandidates) {
    lines.push("- Issue #" + item.issue + " / PR #" + item.pullRequest + ": **" +
      escapeMarkdown(item.status) + "**; eligible: " + String(item.eligible) +
      "; merge gate: " + escapeMarkdown(item.mergeGate));
    for (const reason of Array.isArray(item.blockers) ? item.blockers : []) {
      lines.push("  - " + escapeMarkdown(reason));
    }
    for (const reason of Array.isArray(item.staleReasons) ? item.staleReasons : []) {
      lines.push("  - stale: " + escapeMarkdown(reason));
    }
  }
  lines.push("", "## Held merge gates (" + queue.heldGates.length + ")", "");
  if (queue.heldGates.length === 0) lines.push("_No merge gate is currently held._", "");
  for (const gate of queue.heldGates) {
    lines.push("- Issue #" + gate.issue + " / PR #" + gate.pullRequest + " on " + escapeMarkdown(gate.targetBranch));
  }
  lines.push("", "## Validation", "", "**" + (queue.ok ? "Passed" : "Failed") + "**");
  if (Array.isArray(queue.errors) && queue.errors.length) {
    for (const error of queue.errors) lines.push("- " + escapeMarkdown(error));
  } else {
    lines.push("_No task-graph validation errors._");
  }
  lines.push("", "Use this report as a handoff when the owner next starts an agent session; re-fetch live issue/PR/lease state before claiming work.", "");
  return lines.join("\n");
}

function buildArtifact(queue, context = {}) {
  return {
    schemaVersion: 1,
    artifactKind: "derived-agent-ready-queue",
    authoritativeSource: "GitHub issue DAG and live repository records",
    agentActivation: "owner-only",
    generatedAt: context.generatedAt || null,
    repository: context.repository || null,
    eventName: context.eventName || null,
    workflowRunId: context.sourceRunId || null,
    runAttempt: context.runAttempt || null,
    triggerSha: context.triggerSha || null,
    sourceRunId: context.sourceRunId || null,
    targetBranchSha: queue.targetBranchSha || null,
    queue
  };
}

function extractQueueFromLogs(logs) {
  if (typeof logs !== "string" || !logs.trim()) throw new Error("source audit logs are empty");
  const matches = [];
  for (const line of logs.split(/\r?\n/)) {
    const start = line.indexOf("{");
    if (start < 0) continue;
    try {
      const value = JSON.parse(line.slice(start).trim());
      if (value && typeof value === "object" && value.ok === true &&
          Array.isArray(value.readyCandidates) && Array.isArray(value.deferredCandidates) &&
          Array.isArray(value.integrationCandidates) && Array.isArray(value.heldGates)) {
        matches.push(value);
      }
    } catch {}
  }
  if (matches.length !== 1) {
    throw new Error("expected exactly one successful complete ready-queue record in source audit logs; found " + matches.length);
  }
  return matches[0];
}

function shouldPublishHandoff({ workflowName, conclusion, jobs }) {
  if (conclusion !== "success") {
    return { shouldPublish: false, reason: "source-workflow-did-not-succeed" };
  }
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return { shouldPublish: false, reason: "source-workflow-had-no-jobs" };
  }
  const auditJob = jobs.find(job =>
    job && (job.name === "audit" || job.name === "audit / validate" ||
      (typeof job.name === "string" && job.name.endsWith("/ validate")))
  );
  if (!auditJob) {
    return { shouldPublish: false, reason: "source-audit-job-not-found" };
  }
  if (auditJob.conclusion !== "success") {
    return { shouldPublish: false, reason: "source-audit-job-not-successful" };
  }
  if (workflowName === "Agent task graph audit after PR checks") {
    const markerJob = jobs.find(job => job && job.name === "mark-complete");
    if (!markerJob || markerJob.conclusion !== "success") {
      return { shouldPublish: false, reason: "post-ci-success-marker-not-saved" };
    }
  }
  return { shouldPublish: true, reason: "complete-successful-audit" };
}

function main(argv = process.argv.slice(2), env = process.env) {
  const [logPath, artifactPath] = argv;
  if (!logPath || !artifactPath) throw new Error("usage: render-agent-ready-queue.js <source-audit-log> <artifact-json>");
  const queue = extractQueueFromLogs(fs.readFileSync(logPath, "utf8"));
  const context = {
    repository: env.GITHUB_REPOSITORY,
    eventName: env.SOURCE_EVENT_NAME,
    sourceRunId: env.SOURCE_RUN_ID,
    triggerSha: env.SOURCE_HEAD_SHA,
    generatedAt: env.AUDIT_GENERATED_AT || null
  };
  fs.writeFileSync(artifactPath, JSON.stringify(buildArtifact(queue, context), null, 2) + "\n");
  process.stdout.write(renderReadyQueue(queue, context) + "\n");
}

if (require.main === module) {
  try { main(); }
  catch (error) {
    process.stderr.write(String(error && error.message ? error.message : error) + "\n");
    process.exitCode = 1;
  }
}

module.exports = { escapeMarkdown, renderReadyQueue, buildArtifact, extractQueueFromLogs, shouldPublishHandoff };
