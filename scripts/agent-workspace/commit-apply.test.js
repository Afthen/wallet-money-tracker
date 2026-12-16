"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const lease = require("../agent-lease-registry");
const { buildCommitPlan, verifyCreatedCommit, assertReleaseAllowed, parsePatchPaths } = require("./commit-apply");
const { parseCommit } = require("./commit-apply-runner");
const { execFileSync } = require("node:child_process");
const commitApplySchema = require("../../schemas/agent-workspace/commit-apply.v1.schema.json");

const sourceSha = "c7491fdd6c1b1c7f0826af1abaebbafe465979ac255204b6abcda0be329d827b";
const targetSha = "d356c145c5d53792fc9634defed572808dd95561d49492686ec8be41b599e429";
const branch = "refs/heads/feat/508-commit-apply-core";
const paths = ["js/example.js", "src/example.ts"];
const sharedResources = ["workspace artifact integrity manifest"];
const now = "2026-12-16T09:30:00.000Z";
const commitTimestamp = "2026-12-16T09:29:00.000Z";
const commitEventId = "evt-537-commit-test";
const expectedTreeSha = "c".repeat(64);

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "commit-apply-"));
  const archivePath = path.join(root, "artifact.zip");
  fs.writeFileSync(archivePath, "synthetic archive bytes");
  const archiveDigest = "sha256:" + crypto.createHash("sha256").update(fs.readFileSync(archivePath)).digest("hex");
  const directory = path.join(root, "extracted");
  fs.mkdirSync(directory);
  const execution = { taskId: "repository-checks", executionId: "exec-537-test", eventId: "evt-537-test", occurredAt: "2026-12-16T09:00:00Z", runId: "12345", iteration: 1, maxIterations: 5 };
  const request = { schemaVersion: 1, status: "accepted", requestId: "req-537-test", taskId: "repository-checks", commitSha: sourceSha, execution, files: paths.map(file => ({ operation: "write", path: file, sha256: "0".repeat(64) })) };
  const patch = paths.map(file => "diff --git a/" + file + " b/" + file + "\nnew file mode 100644\n--- /dev/null\n+++ b/" + file + "\n@@ -0,0 +1 @@\n+test\n").join("");
  fs.writeFileSync(path.join(directory, "workspace.patch"), patch);
  fs.writeFileSync(path.join(directory, "request.json"), JSON.stringify(request, null, 2) + "\n");
  const result = { schemaVersion: 1, status: "success", requestId: request.requestId, taskId: request.taskId, requestedCommitSha: sourceSha, checkedOutCommitSha: sourceSha, execution, changedPaths: paths, errors: [], commands: [] };
  fs.writeFileSync(path.join(directory, "result.json"), JSON.stringify(result, null, 2) + "\n");
  const resultBytes = fs.readFileSync(path.join(directory, "result.json"));
  const checkpoint = { schemaVersion: 1, status: "success", requestId: request.requestId, taskId: request.taskId, requestedCommitSha: sourceSha, checkedOutCommitSha: sourceSha, execution, result: { path: "result.json", size: resultBytes.length, sha256: crypto.createHash("sha256").update(resultBytes).digest("hex") } };
  fs.writeFileSync(path.join(directory, "checkpoint.json"), JSON.stringify(checkpoint, null, 2) + "\n");
  const entries = ["checkpoint.json", "request.json", "result.json", "workspace.patch"].sort().map(name => {
    const bytes = fs.readFileSync(path.join(directory, name));
    return { path: name, size: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
  });
  fs.writeFileSync(path.join(directory, "SHA256SUMS.json"), JSON.stringify({ schemaVersion: 1, algorithm: "sha256", files: entries }, null, 2) + "\n");
  const normalized = lease.normalizeRequest({ taskId: "issue-537", executionId: execution.executionId, workflowRunId: execution.runId, branch, sourceSha, targetBranchSha: targetSha, writeSet: paths, sharedResources });
  const activeLease = { ...normalized, targetBranchSha: targetSha, fencingToken: 41, acquiredAt: "2026-12-16T09:00:00.000Z", renewedAt: "2026-12-16T09:10:00.000Z", expiresAt: "2026-12-16T10:00:00.000Z" };
  const registry = { schemaVersion: 1, revision: 41, sequence: 41, updatedAt: "2026-12-16T09:10:00.000Z", activeLeases: [activeLease], audit: [] };
  const task = { issue: 537, issueState: "open", readiness: "active", branch, writeSet: paths, sharedResources, checkpoint: { branch, base: sourceSha } };
  const input = { task, leaseRegistry: registry, leaseId: activeLease.leaseId, fencingToken: 41, targetRef: { ref: branch, sha: targetSha }, artifactDirectory: directory, archivePath, expectedArchiveSha256: archiveDigest, commitTimestamp, commitEventId, expectedTreeSha, now };
  return { root, directory, archivePath, archiveDigest, request, result, checkpoint, patch, activeLease, registry, task, input };
}

test("builds a commit plan only from an intact exact lease-bound artifact", async () => {
  const f = fixture(), plan = await buildCommitPlan(f.input);
  assert.equal(plan.action, "apply");
  assert.equal(plan.parentSha, targetSha);
  assert.equal(plan.expectedHeadSha, targetSha);
  assert.equal(plan.sourceSha, sourceSha);
  assert.deepEqual(plan.paths, paths);
  assert.equal(plan.identity.taskId, "issue-537");
  assert.equal(plan.identity.eventId, commitEventId);
  assert.notEqual(plan.identity.eventId, f.request.execution.eventId);
  assert.equal(plan.expectedTreeSha, expectedTreeSha);
  assert.equal(plan.updateStrategy, "exact-old-sha");
  assert.match(plan.message, /Event-Id: evt-537-commit-test/);
  assert.match(plan.message, /Occurred-At: 2026-12-16T09:29:00\.000Z/);
});

test("rejects missing targetBranchSha", async () => {
  const f = fixture(); delete f.activeLease.targetBranchSha;
  f.activeLease.requestDigest = lease.normalizeRequest({ ...f.activeLease, requestDigest: undefined }).requestDigest;
  await assert.rejects(buildCommitPlan(f.input), /targetBranchSha/);
});

test("rejects expired, wrong-token, wrong-branch, and expanded lease claims", async () => {
  for (const mutate of [
    f => { f.activeLease.expiresAt = "2026-12-16T09:00:00.000Z"; },
    f => { f.input.fencingToken = 42; },
    f => { f.activeLease.branch = "refs/heads/other"; },
    f => { f.activeLease.writeSet = ["src/example.ts"]; }
  ]) { const f = fixture(); mutate(f); await assert.rejects(buildCommitPlan(f.input)); }
});

test("rejects main, agent-leases, queued, and closed targets", async () => {
  for (const mutate of [
    f => { f.task.branch = "refs/heads/main"; f.task.checkpoint.branch = "refs/heads/main"; },
    f => { f.task.branch = "refs/heads/agent-leases"; f.task.checkpoint.branch = "refs/heads/agent-leases"; },
    f => { f.task.readiness = "queued"; },
    f => { f.task.issueState = "closed"; }
  ]) { const f = fixture(); mutate(f); await assert.rejects(buildCommitPlan(f.input)); }
});

test("rejects target-ref movement and patch paths outside the reservation", async () => {
  const moved = fixture(); moved.input.targetRef.sha = sourceSha;
  await assert.rejects(buildCommitPlan(moved.input), /moved/);
  const expanded = fixture();
  fs.appendFileSync(path.join(expanded.directory, "workspace.patch"), "diff --git a/package.json b/package.json\nnew file mode 100644\n");
  const patchBytes = fs.readFileSync(path.join(expanded.directory, "workspace.patch"));
  const manifestPath = path.join(expanded.directory, "SHA256SUMS.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const entry = manifest.files.find(item => item.path === "workspace.patch");
  entry.size = patchBytes.length; entry.sha256 = crypto.createHash("sha256").update(patchBytes).digest("hex");
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  await assert.rejects(buildCommitPlan(expanded.input), /changedPaths|reserved write set/);
});

test("rejects failed artifacts", async () => {
  const f = fixture(), result = JSON.parse(fs.readFileSync(path.join(f.directory, "result.json"), "utf8"));
  result.status = "failure";
  fs.writeFileSync(path.join(f.directory, "result.json"), JSON.stringify(result, null, 2) + "\n");
  await assert.rejects(buildCommitPlan(f.input));
});

test("verifies exact created-commit parent, paths, committer date, and trailers", async () => {
  const f = fixture(), plan = await buildCommitPlan(f.input);
  const commit = { branch, sha: "a".repeat(64), parentShas: [targetSha], paths, treeSha: expectedTreeSha, committerDate: commitTimestamp, message: plan.message };
  assert.equal(verifyCreatedCommit({ ...plan, expectedCommitSha: commit.sha }, commit), true);
  assert.throws(() => verifyCreatedCommit({ ...plan, expectedCommitSha: commit.sha }, { ...commit, committerDate: now }), /timestamp/);
  assert.throws(() => verifyCreatedCommit({ ...plan, expectedCommitSha: commit.sha }, { ...commit, treeSha: "d".repeat(64) }), /parent, or source-native timestamp/);
});

test("recognizes only an exact already-applied Event-Id retry", async () => {
  const f = fixture(), plan = await buildCommitPlan(f.input);
  const existing = { eventId: commitEventId, branch, sha: "b".repeat(64), parentSha: targetSha, treeSha: expectedTreeSha, paths, committerDate: commitTimestamp, message: plan.message };
  f.input.existingCommit = existing; f.input.targetRef.sha = existing.sha;
  const retry = await buildCommitPlan(f.input);
  assert.equal(retry.action, "already-applied");
  assert.equal(retry.commitSha, existing.sha);
  assert.equal(retry.identity.eventId, commitEventId);
  f.input.existingCommit = { ...existing, paths: ["src/example.ts"] };
  await assert.rejects(buildCommitPlan(f.input), /differs/);
});

test("lease release requires the writer to be terminal and the lease still active", () => {
  assert.equal(assertReleaseAllowed({ writerStatus: "completed", writerConclusion: "success", leaseActive: true }), true);
  assert.equal(assertReleaseAllowed({ writerStatus: "completed", writerConclusion: "failure", leaseActive: true }), true);
  assert.throws(() => assertReleaseAllowed({ writerStatus: "in_progress", writerConclusion: null, leaseActive: true }));
  assert.throws(() => assertReleaseAllowed({ writerStatus: "completed", writerConclusion: "success", leaseActive: false }));
});

test("rejects non-canonical and duplicate patch paths", () => {
  assert.throws(() => parsePatchPaths("diff --git a/src/../secret b/src/../secret\n"));
  assert.throws(() => parsePatchPaths("diff --git a/src/x b/src/x\ndiff --git a/src/x b/src/x\n"));
});


test("requires a distinct commit event ID and a verified expected tree SHA", async () => {
  const missingEvent = fixture(); delete missingEvent.input.commitEventId;
  await assert.rejects(buildCommitPlan(missingEvent.input), /commit eventId/);
  const reusedEvent = fixture(); reusedEvent.input.commitEventId = reusedEvent.request.execution.eventId;
  await assert.rejects(buildCommitPlan(reusedEvent.input), /commit eventId/);
  const missingTree = fixture(); delete missingTree.input.expectedTreeSha;
  await assert.rejects(buildCommitPlan(missingTree.input), /expectedTreeSha/);
});

test("commit-apply schema requires action-specific fields and includes the verified patch", () => {
  const apply = commitApplySchema.allOf.find(rule => rule.if?.properties?.action?.const === "apply");
  const already = commitApplySchema.allOf.find(rule => rule.if?.properties?.action?.const === "already-applied");
  assert.ok(apply && already);
  for (const field of ["parentSha", "sourceSha", "targetBranchSha", "expectedHeadSha", "expectedTreeSha", "paths", "patch", "commitTimestamp", "message", "updateStrategy"]) assert.ok(apply.then.required.includes(field), field + " must be required for apply.");
  for (const field of ["commitSha", "eventId", "treeSha"]) assert.ok(already.then.required.includes(field), field + " must be required for already-applied.");
  assert.equal(commitApplySchema.properties.patch.type, "string");
});

test("resource-only v1 lease identities remain readable and cannot authorize a commit", async () => {
  const request = lease.normalizeRequest({
    taskId: "issue-537",
    executionId: "exec-537-resource-only",
    workflowRunId: "12346",
    branch: "feat/logical-resource",
    sourceSha,
    writeSet: [],
    sharedResources: ["agent-lease-takeover-probe"]
  });
  assert.equal(request.targetBranchSha, null);
  const acquired = lease.acquire(lease.createEmptyRegistry(now), request, { now, ttlSeconds: 900 });
  assert.equal(lease.validateRegistry(acquired.registry), acquired.registry);
  assert.equal(acquired.lease.targetBranchSha, null);
  const f = fixture();
  const resourceTask = {
    ...f.input.task,
    writeSet: [],
    sharedResources: ["agent-lease-takeover-probe"],
    branch: "refs/heads/feat/logical-resource",
    checkpoint: { branch: "refs/heads/feat/logical-resource", base: sourceSha }
  };
  const resourceInput = {
    ...f.input,
    task: resourceTask,
    leaseRegistry: acquired.registry,
    leaseId: acquired.lease.leaseId,
    fencingToken: acquired.lease.fencingToken,
    targetRef: { ref: resourceTask.branch, sha: sourceSha }
  };
  return assert.rejects(buildCommitPlan(resourceInput), /non-empty reserved write set/);
});

test("commit writer inspects the actual created Git commit without an undefined runner", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "commit-inspection-"));
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace);
  const git = args => execFileSync("git", args, { cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(["init", "--object-format=sha256", "-b", "feat/commit-inspection"]);
  git(["config", "user.name", "Wallet Test"]);
  git(["config", "user.email", "wallet-test@example.invalid"]);
  fs.writeFileSync(path.join(workspace, "tracked.txt"), "verified\n");
  git(["add", "tracked.txt"]);
  git(["commit", "-m", "synthetic writer commit"]);
  const sha = git(["rev-parse", "HEAD"]);
  const parsed = parseCommit(workspace, sha);
  assert.equal(parsed.sha, sha);
  assert.equal(parsed.branch, "refs/heads/feat/commit-inspection");
  assert.equal(parsed.parentShas.length, 0);
  assert.equal(parsed.paths[0], "tracked.txt");
  assert.match(parsed.committerDate, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(parsed.message, /synthetic writer commit/);
});
