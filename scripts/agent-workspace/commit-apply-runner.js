"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const lease = require("../agent-lease-registry");
const { buildCommitPlan, verifyCreatedCommit, parsePatchPaths } = require("./commit-apply");
const { verifyArtifact, safeRelativePath } = require("./verify-artifact");

function parseTaskMetadata(body) {
  if (typeof body !== "string") throw new Error("live issue body is required.");
  const start = "<!-- agent-task:v1 -->", end = "<!-- /agent-task:v1 -->";
  const a = body.indexOf(start), b = body.indexOf(end, a + start.length);
  if (a < 0 || b < 0 || body.indexOf(start, a + start.length) >= 0) throw new Error("issue must contain exactly one task metadata block.");
  const block = body.slice(a + start.length, b);
  const match = block.match(/^\s*```json([\s\S]*?)```\s*$/);
  if (!match) throw new Error("task metadata block must contain one JSON object.");
  const metadata = JSON.parse(match[1]);
  if (metadata.schemaVersion !== 1 || !Number.isSafeInteger(metadata.issue) || !Array.isArray(metadata.writeSet)) {
    throw new Error("task metadata does not satisfy the version 1 commit contract.");
  }
  return metadata;
}

function safeExtractArchive(archivePath, destination, execute = execFileSync) {
  const listing = execute("unzip", ["-Z", "-1", archivePath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
  if (!listing) throw new Error("workspace artifact ZIP is empty.");
  for (const entry of listing.split("\n")) {
    const normalized = entry.endsWith("/") ? entry.slice(0, -1) : entry;
    if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) throw new Error("artifact ZIP contains an absolute path.");
    safeRelativePath(normalized);
  }
  const verbose = execute("zipinfo", ["-l", archivePath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (verbose.split("\n").some(line => /^l[rwx-]{9}\s/.test(line))) throw new Error("artifact ZIP contains a symbolic link.");
  execute("unzip", ["-q", archivePath, "-d", destination], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return listing.split("\n").length;
}

function assertActiveLease(registryValue, input) {
  const registry = lease.validateRegistry(registryValue);
  const matches = registry.activeLeases.filter(item => item.leaseId === input.leaseId);
  if (matches.length !== 1) throw new Error("the exact commit-apply lease is not active.");
  const active = matches[0];
  if (active.fencingToken !== input.fencingToken ||
      active.taskId !== "issue-" + input.issue ||
      active.executionId !== input.executionId ||
      String(active.workflowRunId) !== String(input.runId) ||
      active.branch !== input.branch ||
      !active.writeSet.length ||
      JSON.stringify(active.writeSet) !== JSON.stringify(input.writeSet) ||
      Date.parse(active.expiresAt) <= Date.parse(input.now)) {
    throw new Error("the active lease identity, fencing token, reservation, or expiry changed.");
  }
  return active;
}

function buildPushArgs(branchValue, commitSha, targetBranchSha) {
  const branch = lease.normalizeBranch(branchValue);
  if (branch === "refs/heads/main" || branch === "refs/heads/agent-leases") throw new Error("protected branches cannot receive workspace commits.");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commitSha || "") ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(targetBranchSha || "")) {
    throw new Error("commit push requires exact commit and expected-old SHA values.");
  }
  return ["push", "origin", "--force-with-lease=" + branch + ":" + targetBranchSha.toLowerCase(), commitSha.toLowerCase() + ":" + branch];
}

function run(command, args, options = {}) {
  const result = execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    ...options
  });
  return Buffer.isBuffer(result) ? result : result.trimEnd();
}

function git(workspace, args, options = {}) {
  return run("git", ["-C", workspace, ...args], options);
}

function parseCommit(workspace, sha) {
  const raw = git(workspace, ["cat-file", "-p", sha]);
  const lines = raw.split("\n");
  const tree = lines.find(line => line.startsWith("tree "))?.slice(5);
  const parents = lines.filter(line => line.startsWith("parent ")).map(line => line.slice(7));
  const committer = lines.find(line => line.startsWith("committer "));
  const dateMatch = committer && committer.match(/> (\d+) ([+-]\d{4})$/);
  const committerDate = dateMatch
    ? new Date(Number(dateMatch[1]) * 1000).toISOString()
    : null;
  const separator = raw.indexOf("\n\n");
  const message = separator >= 0 ? raw.slice(separator + 2).trimEnd() : "";
  const paths = git(workspace, ["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", sha]).split("\n").filter(Boolean).sort();
  return { branch: "refs/heads/" + git(workspace, ["branch", "--show-current"]), sha, parentShas: parents, treeSha: tree, committerDate, message, paths };
}

async function main(env = process.env, deps = {}) {
  const execute = deps.execFileSync || execFileSync;
  const command = (cmd, args, options = {}) => {
    const result = execute(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024, ...options });
    return Buffer.isBuffer(result) ? result : result.trimEnd();
  };
  const repo = env.GITHUB_REPOSITORY || "";
  const runId = String(env.GITHUB_RUN_ID || "");
  const issueNumber = Number(env.ISSUE_NUMBER);
  const workspace = path.resolve(env.WORKSPACE_DIR || "");
  const artifactDirectory = path.resolve(env.ARTIFACT_DIR || "");
  const archivePath = path.resolve(env.ARTIFACT_ARCHIVE || "");
  const leaseId = env.LEASE_ID || "";
  const fencingToken = Number(env.FENCING_TOKEN);
  const targetBranchSha = env.TARGET_BRANCH_SHA || "";
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !/^\d+$/.test(runId) ||
      !Number.isSafeInteger(issueNumber) || issueNumber < 1 || !workspace || !artifactDirectory ||
      !archivePath || !leaseId || !Number.isSafeInteger(fencingToken) || fencingToken < 1) {
    throw new Error("commit-apply runner identity and paths are incomplete.");
  }
  if (env.GITHUB_ACTOR !== env.REPOSITORY_OWNER || env.ISSUE_USER !== env.REPOSITORY_OWNER ||
      env.ISSUE_STATE !== "open" || !String(env.ISSUE_TITLE || "").startsWith("[AGENT WORKSPACE]")) {
    throw new Error("commit application is restricted to an open owner-authored workspace issue.");
  }
  const api = (endpoint) => JSON.parse(command("gh", ["api", "--hostname", "github.com", "repos/" + repo + "/" + endpoint]));
  const issue = api("issues/" + issueNumber);
  if (issue.state !== "open" || issue.user?.login !== env.REPOSITORY_OWNER ||
      !String(issue.title || "").startsWith("[AGENT WORKSPACE]")) {
    throw new Error("live issue authorization/state no longer permits commit application.");
  }
  const task = parseTaskMetadata(issue.body);
  const branch = lease.normalizeBranch(task.checkpoint?.branch);
  if (branch === "refs/heads/main" || branch === "refs/heads/agent-leases") throw new Error("protected refs cannot receive workspace commits.");
  const branchName = branch.slice("refs/heads/".length);
  const requestPath = path.join(artifactDirectory, "request.json");
  const requestArtifact = JSON.parse(fs.readFileSync(requestPath, "utf8"));
  const commitIntent = JSON.parse(fs.readFileSync(path.join(artifactDirectory, "commit-intent.json"), "utf8"));
  if (commitIntent.schemaVersion !== 1 ||
      String(commitIntent.runId) !== runId ||
      String(commitIntent.runAttempt) !== String(env.GITHUB_RUN_ATTEMPT || "1") ||
      commitIntent.executionId !== requestArtifact.execution?.executionId ||
      commitIntent.sourceEventId !== requestArtifact.execution?.eventId ||
      !/^commit-[0-9]+-[0-9]+$/.test(commitIntent.commitEventId) ||
      !Number.isFinite(Date.parse(commitIntent.occurredAt)) ||
      new Date(commitIntent.occurredAt).toISOString() !== commitIntent.occurredAt) {
    throw new Error("persisted commit intent does not match the exact workspace execution and workflow attempt.");
  }
  const taskDefinitions = JSON.parse(fs.readFileSync(path.join(__dirname, "tasks.json"), "utf8"));
  const taskDefinition = taskDefinitions.tasks[requestArtifact.taskId];
  if (!taskDefinition) throw new Error("artifact task profile is not registered in the trusted task manifest.");
  const writeSet = [...new Set([...task.writeSet, ...(taskDefinition.outputPaths || [])])].sort();
  const sharedResources = [...new Set([...(task.sharedResources || []), ...(taskDefinition.sharedResources || [])])].sort();
  const now = new Date().toISOString();

  const artifactList = api("actions/runs/" + runId + "/artifacts");
  const artifactName = "agent-workspace-" + runId + "-" + String(env.GITHUB_RUN_ATTEMPT || "1");
  const matches = (artifactList.artifacts || []).filter(item => item.name === artifactName && !item.expired);
  if (matches.length !== 1 || !matches[0].digest) throw new Error("exact workspace artifact is missing, expired, duplicated, or has no API digest.");
  const artifact = matches[0];
  const zip = command("gh", ["api", "--hostname", "github.com", "repos/" + repo + "/actions/artifacts/" + artifact.id + "/zip"], { encoding: "buffer" });
  fs.writeFileSync(archivePath, zip);
  safeExtractArchive(archivePath, artifactDirectory, execute);
  const verified = await verifyArtifact({
    artifactDirectory, archivePath, expectedArchiveSha256: artifact.digest
  });
  const registryResponse = api("contents/registry.json?ref=agent-leases");
  const registry = JSON.parse(Buffer.from(registryResponse.content, "base64").toString("utf8"));
  const active = assertActiveLease(registry, {
    leaseId, fencingToken, issue: issueNumber, executionId: requestArtifact.execution.executionId,
    runId, branch, writeSet, now
  });
  if (active.targetBranchSha !== targetBranchSha) throw new Error("lease targetBranchSha differs from the acquired target SHA.");
  const targetRef = api("git/ref/heads/" + encodeURIComponent(branchName).replaceAll("%2F", "/"));
  const currentSha = targetRef.object?.sha;
  if (currentSha !== targetBranchSha) throw new Error("target branch moved before commit application.");
  const localHead = command("git", ["-C", workspace, "rev-parse", "HEAD"]);
  if (localHead !== targetBranchSha) throw new Error("writer checkout is not at the exact leased target SHA.");
  if (command("git", ["-C", workspace, "status", "--porcelain"])) throw new Error("writer checkout must be clean before applying an artifact patch.");

  const patch = fs.readFileSync(path.join(artifactDirectory, "workspace.patch"), "utf8");
  const patchPaths = parsePatchPaths(patch);
  if (patchPaths.some(value => !writeSet.includes(value))) throw new Error("workspace patch exceeds the exact reserved write set.");
  command("git", ["-C", workspace, "apply", "--cached", "--check", path.join(artifactDirectory, "workspace.patch")]);
  command("git", ["-C", workspace, "apply", "--cached", path.join(artifactDirectory, "workspace.patch")]);
  const expectedTreeSha = command("git", ["-C", workspace, "write-tree"]);
  const commitTimestamp = commitIntent.occurredAt;
  const commitEventId = commitIntent.commitEventId;
  const input = {
    task: {
      issue: issueNumber, issueState: issue.state, readiness: task.readiness, branch,
      writeSet, sharedResources, checkpoint: task.checkpoint
    },
    leaseRegistry: registry, leaseId, fencingToken,
    targetRef: { ref: branch, sha: currentSha },
    artifactDirectory, archivePath, expectedArchiveSha256: artifact.digest,
    expectedTreeSha, commitTimestamp, commitEventId, now
  };
  const plan = await buildCommitPlan(input);
  if (plan.action !== "apply" || plan.parentSha !== targetBranchSha) throw new Error("commit plan did not authorize a new exact-parent commit.");

  const messageFile = path.join(os.tmpdir(), "wallet-commit-message-" + runId);
  fs.writeFileSync(messageFile, plan.message + "\n");
  const commitSha = command("git", ["-C", workspace, "commit-tree", expectedTreeSha, "-p", targetBranchSha, "-F", messageFile], {
    env: { ...process.env, GIT_AUTHOR_NAME: "Wallet Governance", GIT_AUTHOR_EMAIL: "wallet-governance@users.noreply.github.com",
      GIT_COMMITTER_NAME: "Wallet Governance", GIT_COMMITTER_EMAIL: "wallet-governance@users.noreply.github.com",
      GIT_AUTHOR_DATE: commitTimestamp, GIT_COMMITTER_DATE: commitTimestamp }
  });
  const created = parseCommit(workspace, commitSha);
  verifyCreatedCommit({ ...plan, expectedCommitSha: commitSha }, created);

  const beforePushNow = new Date().toISOString();
  const latestRegistryResponse = api("contents/registry.json?ref=agent-leases");
  const latestRegistry = JSON.parse(Buffer.from(latestRegistryResponse.content, "base64").toString("utf8"));
  assertActiveLease(latestRegistry, {
    leaseId, fencingToken, issue: issueNumber, executionId: active.executionId,
    runId, branch, writeSet, now: beforePushNow
  });
  const latestRef = api("git/ref/heads/" + encodeURIComponent(branchName).replaceAll("%2F", "/"));
  if (latestRef.object?.sha !== targetBranchSha) throw new Error("target branch moved during commit preparation; refusing a non-fast-forward update.");

  command("git", ["-C", workspace, ...buildPushArgs(branch, commitSha, targetBranchSha)]);
  const confirmedRef = api("git/ref/heads/" + encodeURIComponent(branchName).replaceAll("%2F", "/"));
  if (confirmedRef.object?.sha !== commitSha) throw new Error("GitHub target ref does not resolve to the exact created commit after push.");
  process.stdout.write(JSON.stringify({
    status: "committed", issue: issueNumber, branch, parentSha: targetBranchSha,
    commitSha, treeSha: expectedTreeSha, paths: plan.paths, leaseId, fencingToken,
    artifact: verified, commitEventId
  }, null, 2) + "\n");
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(String(error.stack || error) + "\n");
    process.exitCode = 1;
  });
}

module.exports = { parseTaskMetadata, assertActiveLease, parseCommit, safeExtractArchive, buildPushArgs, main };
