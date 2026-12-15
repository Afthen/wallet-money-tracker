"use strict";

const CACHE_SCHEMA_VERSION = 1;
const MAX_COMMIT_INVENTORIES = 500;
const MAX_WORKFLOW_RUNS = 2000;
const MAX_COMMITS_PER_PULL_REQUEST = 10000;
const SHA_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function validSha(value) {
  return typeof value === "string" && SHA_PATTERN.test(value);
}

function validCommit(value) {
  return Boolean(value && typeof value === "object" && validSha(value.sha) &&
    typeof value.message === "string" &&
    (value.authoredAt === null || typeof value.authoredAt === "string") &&
    (value.committedAt === null || typeof value.committedAt === "string") &&
    Array.isArray(value.parentShas) && value.parentShas.every(validSha));
}

function validRunRecord(value, id, headSha, runAttempt) {
  return Boolean(value && typeof value === "object" && value.id === id &&
    value.headSha === headSha && value.runAttempt === runAttempt &&
    value.status === "completed" && typeof value.conclusion === "string" &&
    typeof value.event === "string" && typeof value.createdAt === "string" &&
    Array.isArray(value.attempts));
}

function emptyCache(repositoryFullName) {
  return {
    schemaVersion: CACHE_SCHEMA_VERSION,
    repositoryFullName,
    commits: [],
    workflowRuns: []
  };
}

function createEvidenceCache(input, repositoryFullName) {
  const metrics = {
    commitHits: 0,
    commitMisses: 0,
    workflowRunHits: 0,
    workflowRunMisses: 0,
    invalidEntries: 0,
    invalidCache: 0
  };
  if (input === null || input === undefined) return { cache: emptyCache(repositoryFullName), metrics };
  if (!input || typeof input !== "object" || input.schemaVersion !== CACHE_SCHEMA_VERSION ||
      input.repositoryFullName !== repositoryFullName ||
      !Array.isArray(input.commits) || !Array.isArray(input.workflowRuns)) {
    metrics.invalidCache = 1;
    return { cache: emptyCache(repositoryFullName), metrics };
  }

  const cache = emptyCache(repositoryFullName);
  for (const entry of input.commits.slice(-MAX_COMMIT_INVENTORIES)) {
    if (!entry || !Number.isInteger(entry.pullRequestNumber) || entry.pullRequestNumber < 1 ||
        !validSha(entry.headSha) || !Array.isArray(entry.commits) ||
        entry.commits.length > MAX_COMMITS_PER_PULL_REQUEST ||
        !entry.commits.every(validCommit) ||
        (entry.mergeCommit !== null && !validCommit(entry.mergeCommit))) {
      metrics.invalidEntries += 1;
      continue;
    }
    cache.commits.push(cloneJson(entry));
  }
  for (const entry of input.workflowRuns.slice(-MAX_WORKFLOW_RUNS)) {
    if (!entry || !Number.isInteger(entry.id) || entry.id < 1 || !validSha(entry.headSha) ||
        !Number.isInteger(entry.runAttempt) || entry.runAttempt < 1 ||
        !validRunRecord(entry.record, entry.id, entry.headSha, entry.runAttempt)) {
      metrics.invalidEntries += 1;
      continue;
    }
    cache.workflowRuns.push(cloneJson(entry));
  }
  return { cache, metrics };
}

function getCommitInventory(cache, pullRequestNumber, headSha) {
  if (!cache || !Number.isInteger(pullRequestNumber) || !validSha(headSha)) return null;
  const entry = [...cache.commits].reverse().find(item =>
    item.pullRequestNumber === pullRequestNumber && item.headSha === headSha);
  return entry ? cloneJson(entry) : null;
}

function putCommitInventory(cache, pullRequestNumber, headSha, commits, mergeCommit) {
  if (!cache || !Number.isInteger(pullRequestNumber) || pullRequestNumber < 1 ||
      !validSha(headSha) || !Array.isArray(commits) ||
      commits.length > MAX_COMMITS_PER_PULL_REQUEST || !commits.every(validCommit) ||
      (mergeCommit !== null && !validCommit(mergeCommit))) return false;
  cache.commits = cache.commits.filter(item =>
    !(item.pullRequestNumber === pullRequestNumber && item.headSha === headSha));
  cache.commits.push({ pullRequestNumber, headSha, commits: cloneJson(commits), mergeCommit: cloneJson(mergeCommit) });
  if (cache.commits.length > MAX_COMMIT_INVENTORIES) cache.commits = cache.commits.slice(-MAX_COMMIT_INVENTORIES);
  return true;
}

function getWorkflowRun(cache, id, expectedHeadSha, requestedAttempts = [], allowWithoutAttempt = false) {
  if (!cache || !Number.isInteger(id) || id < 1) return null;
  const entry = [...cache.workflowRuns].reverse().find(item =>
    item.id === id && (!validSha(expectedHeadSha) || item.headSha === expectedHeadSha));
  if (!entry) return null;
  const record = entry.record;
  if (!record || record.status !== "completed" || typeof record.conclusion !== "string") return null;
  const attempts = Array.isArray(requestedAttempts) ? requestedAttempts : [];
  if (attempts.length) {
    const available = new Set(record.attempts.map(item => item && item.runAttempt).filter(Number.isInteger));
    if (!attempts.every(attempt => available.has(attempt))) return null;
  } else if (!allowWithoutAttempt) {
    return null;
  }
  return cloneJson(record);
}

function putWorkflowRun(cache, record, requestedAttempts = [], allowWithoutAttempt = false) {
  if (!cache || !record || !Number.isInteger(record.id) || record.id < 1 ||
      !validSha(record.headSha) || !Number.isInteger(record.runAttempt) || record.runAttempt < 1 ||
      record.status !== "completed" || typeof record.conclusion !== "string" ||
      typeof record.event !== "string" || typeof record.createdAt !== "string" ||
      !Array.isArray(record.attempts)) return false;
  const attempts = Array.isArray(requestedAttempts) ? requestedAttempts : [];
  const available = new Set(record.attempts.map(item => item && item.runAttempt).filter(Number.isInteger));
  if (attempts.length) {
    if (!attempts.every(attempt => available.has(attempt))) return false;
  } else if (!allowWithoutAttempt) {
    return false;
  }
  cache.workflowRuns = cache.workflowRuns.filter(item =>
    !(item.id === record.id && item.headSha === record.headSha));
  cache.workflowRuns.push({
    id: record.id,
    headSha: record.headSha,
    runAttempt: record.runAttempt,
    record: cloneJson(record)
  });
  if (cache.workflowRuns.length > MAX_WORKFLOW_RUNS) cache.workflowRuns = cache.workflowRuns.slice(-MAX_WORKFLOW_RUNS);
  return true;
}


function serializeEvidenceCache(cache, maxBytes = 20 * 1024 * 1024) {
  const output = cloneJson(cache || emptyCache("unknown/unknown"));
  let prunedEntries = 0;
  const byteLength = () => Buffer.byteLength(JSON.stringify(output), "utf8");
  while (byteLength() > maxBytes && (output.workflowRuns.length || output.commits.length)) {
    if (output.workflowRuns.length) output.workflowRuns.shift();
    else output.commits.shift();
    prunedEntries += 1;
  }
  return { content: JSON.stringify(output), prunedEntries };
}

module.exports = {
  CACHE_SCHEMA_VERSION,
  createEvidenceCache,
  getCommitInventory,
  putCommitInventory,
  getWorkflowRun,
  putWorkflowRun,
  serializeEvidenceCache
};
