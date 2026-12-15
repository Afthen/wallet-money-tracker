"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  CACHE_SCHEMA_VERSION,
  createEvidenceCache,
  getCommitInventory,
  putCommitInventory,
  getWorkflowRun,
  putWorkflowRun,
  serializeEvidenceCache
} = require("../scripts/agent-evidence-cache");

const REPO = "Afthen/wallet-money-tracker";
const HEAD = "a".repeat(64);
const OTHER_HEAD = "b".repeat(64);
const commit = (sha = "c".repeat(64)) => ({
  sha,
  message: "verified commit",
  authoredAt: "2026-12-15T00:00:00Z",
  committedAt: "2026-12-15T00:00:01Z",
  authorLogin: "agent",
  committerLogin: "agent",
  parentShas: ["d".repeat(64)]
});
const run = (overrides = {}) => ({
  id: 123,
  name: "Regression tests",
  event: "pull_request",
  headSha: HEAD,
  status: "completed",
  conclusion: "success",
  createdAt: "2026-12-15T00:00:00Z",
  updatedAt: "2026-12-15T00:05:00Z",
  runAttempt: 2,
  attempts: [
    { runAttempt: 1, status: "completed", conclusion: "failure" },
    { runAttempt: 2, status: "completed", conclusion: "success" }
  ],
  ...overrides
});

test("creates a repository-scoped empty cache", () => {
  const result = createEvidenceCache(null, REPO);
  assert.equal(result.cache.schemaVersion, CACHE_SCHEMA_VERSION);
  assert.equal(result.cache.repositoryFullName, REPO);
  assert.deepEqual(result.cache.commits, []);
  assert.deepEqual(result.cache.workflowRuns, []);
  assert.equal(result.metrics.invalidCache, 0);
});

test("rejects cache from another repository or schema without trusting its entries", () => {
  const wrongRepository = createEvidenceCache({
    schemaVersion: CACHE_SCHEMA_VERSION, repositoryFullName: "other/repo", commits: [], workflowRuns: []
  }, REPO);
  assert.equal(wrongRepository.metrics.invalidCache, 1);
  assert.deepEqual(wrongRepository.cache.commits, []);
  const wrongSchema = createEvidenceCache({
    schemaVersion: CACHE_SCHEMA_VERSION + 1, repositoryFullName: REPO, commits: [], workflowRuns: []
  }, REPO);
  assert.equal(wrongSchema.metrics.invalidCache, 1);
});

test("reuses commit inventory only for the exact PR number and head SHA", () => {
  const { cache } = createEvidenceCache(null, REPO);
  const commits = [commit()];
  assert.equal(putCommitInventory(cache, 42, HEAD, commits, commit("e".repeat(64))), true);
  assert.deepEqual(getCommitInventory(cache, 42, HEAD).commits, commits);
  assert.equal(getCommitInventory(cache, 42, OTHER_HEAD), null);
  assert.equal(getCommitInventory(cache, 43, HEAD), null);
});

test("reuses completed workflow evidence only for exact head SHA and requested attempt", () => {
  const { cache } = createEvidenceCache(null, REPO);
  const record = run();
  assert.equal(putWorkflowRun(cache, record, [1, 2]), true);
  assert.equal(getWorkflowRun(cache, 123, HEAD, [1]).id, 123);
  assert.equal(getWorkflowRun(cache, 123, HEAD, [3]), null);
  assert.equal(getWorkflowRun(cache, 123, OTHER_HEAD, [1]), null);
});

test("does not cache in-progress runs or unqualified check evidence", () => {
  const { cache } = createEvidenceCache(null, REPO);
  assert.equal(putWorkflowRun(cache, run({ status: "in_progress", conclusion: null }), [1, 2]), false);
  assert.equal(putWorkflowRun(cache, run(), [], false), false);
  assert.equal(getWorkflowRun(cache, 123, HEAD, [], true), null);
});

test("event-only completed runs may be reused when no check-attempt assertion is needed", () => {
  const { cache } = createEvidenceCache(null, REPO);
  assert.equal(putWorkflowRun(cache, run(), [], true), true);
  assert.equal(getWorkflowRun(cache, 123, HEAD, [], true).conclusion, "success");
  assert.equal(getWorkflowRun(cache, 123, HEAD, [], false), null);
});

test("bounds serialized cache bytes by pruning optional immutable entries", () => {
  const { cache } = createEvidenceCache(null, REPO);
  assert.equal(putCommitInventory(cache, 42, HEAD, [commit().message = "x".repeat(5000), commit()], null), false);
  const valid = commit();
  valid.message = "x".repeat(5000);
  assert.equal(putCommitInventory(cache, 42, HEAD, [valid], null), true);
  const serialized = serializeEvidenceCache(cache, 512);
  assert.ok(Buffer.byteLength(serialized.content, "utf8") <= 512);
  assert.equal(serialized.prunedEntries, 1);
  assert.deepEqual(JSON.parse(serialized.content).commits, []);
});

test("ignores malformed individual cache entries while retaining valid entries", () => {
  const result = createEvidenceCache({
    schemaVersion: CACHE_SCHEMA_VERSION,
    repositoryFullName: REPO,
    commits: [
      { pullRequestNumber: 1, headSha: HEAD, commits: [commit()], mergeCommit: null },
      { pullRequestNumber: 2, headSha: "not-a-sha", commits: [], mergeCommit: null }
    ],
    workflowRuns: [
      { id: 123, headSha: HEAD, runAttempt: 2, record: run() },
      { id: 124, headSha: HEAD, runAttempt: 1, record: { ...run(), id: 999 } }
    ]
  }, REPO);
  assert.equal(result.metrics.invalidEntries, 2);
  assert.equal(result.cache.commits.length, 1);
  assert.equal(result.cache.workflowRuns.length, 1);
});
