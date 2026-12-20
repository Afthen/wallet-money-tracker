"use strict";

const crypto = require("node:crypto");

const CHECKPOINT_SCHEMA_VERSION = 2;
const MAX_CHECKPOINT_ENTRIES = 250;
const MAX_CHECKPOINT_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_AGE_MS = 60 * 60 * 1000;

function cloneJson(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function readHeaders(error) {
  const source = error && (error.response && error.response.headers || error.headers || error.responseHeaders);
  if (!source) return {};
  if (typeof source.get === "function") {
    return {
      "retry-after": source.get("retry-after"),
      "x-ratelimit-remaining": source.get("x-ratelimit-remaining"),
      "x-ratelimit-reset": source.get("x-ratelimit-reset"),
      "x-ratelimit-limit": source.get("x-ratelimit-limit"),
      "x-ratelimit-used": source.get("x-ratelimit-used"),
      "x-ratelimit-resource": source.get("x-ratelimit-resource")
    };
  }
  const result = {};
  for (const [key, value] of Object.entries(source)) result[String(key).toLowerCase()] = value;
  return result;
}

function errorMessage(error) {
  const messages = [error && error.message];
  if (error && Array.isArray(error.errors)) messages.push(...error.errors.map(item => item && item.message));
  if (error && error.response && error.response.data && Array.isArray(error.response.data.errors)) {
    messages.push(...error.response.data.errors.map(item => item && item.message));
  }
  return messages.filter(Boolean).join(" ").toLowerCase();
}

function parseRetryAfter(value, now = Date.now()) {
  if (value === undefined || value === null || value === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(String(value));
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

function parseResetAt(value) {
  if (value === undefined || value === null || value === "") return null;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return new Date(numeric * 1000).toISOString();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function classifyApiError(error, now = Date.now()) {
  const headers = readHeaders(error);
  const message = errorMessage(error);
  const status = Number(error && (error.status || error.statusCode || (error.response && error.response.status))) || null;
  const retryAfterMs = parseRetryAfter(headers["retry-after"], now);
  const remaining = headers["x-ratelimit-remaining"] === undefined
    ? null : Number(headers["x-ratelimit-remaining"]);
  const resetAt = parseResetAt(headers["x-ratelimit-reset"]);
  const limit = headers["x-ratelimit-limit"] === undefined ? null : Number(headers["x-ratelimit-limit"]);
  const used = headers["x-ratelimit-used"] === undefined ? null : Number(headers["x-ratelimit-used"]);
  const resource = headers["x-ratelimit-resource"] === undefined ? null : String(headers["x-ratelimit-resource"]);

  if (status === 429 || retryAfterMs !== null || /secondary rate limit|abuse detection/.test(message)) {
    return { kind: "secondary", status, retryAfterMs, resetAt, remaining, limit, used, resource };
  }
  if (/api rate limit (?:already )?exceeded|rate limit (?:already )?exceeded/.test(message) || (status === 403 && remaining === 0)) {
    return { kind: "primary", status, retryAfterMs, resetAt, remaining, limit, used, resource };
  }
  if (status === 408 || (status !== null && status >= 500)) {
    return { kind: "transient", status, retryAfterMs, resetAt, remaining, limit, used, resource };
  }
  return { kind: "nonretryable", status, retryAfterMs, resetAt, remaining, limit, used, resource };
}

class RateLimitDeferredError extends Error {
  constructor(details = {}) {
    super("Repository API audit deferred until " + (details.resetAt || "the API budget is available") + ".");
    this.name = "RateLimitDeferredError";
    this.code = "RATE_LIMIT_DEFERRED";
    this.reason = details.reason || "rate-limit";
    this.resetAt = details.resetAt || null;
    this.remaining = Number.isFinite(details.remaining) ? details.remaining : null;
    this.retryAfterMs = Number.isFinite(details.retryAfterMs) ? details.retryAfterMs : null;
    this.status = Number.isFinite(details.status) ? details.status : null;
    this.rateLimit = {
      resource: details.resource || null,
      limit: Number.isFinite(details.limit) ? details.limit : null,
      used: Number.isFinite(details.used) ? details.used : null,
      remaining: this.remaining,
      resetAt: this.resetAt
    };
    this.metrics = details.metrics || null;
  }
}


function defaultSleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function withRateAwareRetry(operation, options = {}) {
  const now = options.now || Date.now;
  const sleep = options.sleep || defaultSleep;
  const random = options.random || Math.random;
  const metrics = options.metrics || {};
  const maxRetries = Number.isInteger(options.maxRetries) ? options.maxRetries : 3;
  const baseDelayMs = Number.isFinite(options.baseDelayMs) ? options.baseDelayMs : 1000;
  const maxBackoffMs = Number.isFinite(options.maxBackoffMs) ? options.maxBackoffMs : 15000;
  const maxPrimaryWaitMs = Number.isFinite(options.maxPrimaryWaitMs) ? options.maxPrimaryWaitMs : 30000;
  const maxSecondaryWaitMs = Number.isFinite(options.maxSecondaryWaitMs) ? options.maxSecondaryWaitMs : 30000;
  let retry = 0;

  while (true) {
    metrics.attempts = (metrics.attempts || 0) + 1;
    try {
      return await operation();
    } catch (error) {
      const classification = classifyApiError(error, now());
      if (classification.kind === "nonretryable") throw error;

      if (classification.kind === "primary") metrics.primaryLimitErrors = (metrics.primaryLimitErrors || 0) + 1;
      if (classification.kind === "secondary") metrics.secondaryLimitErrors = (metrics.secondaryLimitErrors || 0) + 1;
      if (classification.kind === "transient") metrics.transientErrors = (metrics.transientErrors || 0) + 1;

      const resetMs = classification.resetAt ? Date.parse(classification.resetAt) - now() : null;
      if (classification.kind === "primary") {
        if (resetMs !== null && resetMs <= maxPrimaryWaitMs && retry === 0) {
          metrics.retries = (metrics.retries || 0) + 1;
          await sleep(Math.max(0, resetMs) + 1000);
          retry += 1;
          continue;
        }
        metrics.deferred = (metrics.deferred || 0) + 1;
        throw new RateLimitDeferredError({
          reason: "primary-rate-limit",
          resetAt: classification.resetAt,
          remaining: classification.remaining,
          status: classification.status,
          resource: classification.resource,
          limit: classification.limit,
          used: classification.used,
          metrics: cloneJson(metrics)
        });
      }

      const exponential = Math.min(maxBackoffMs, baseDelayMs * (2 ** retry));
      const jitter = Math.floor(Math.max(0, Math.min(1, random())) * Math.min(baseDelayMs, 1000));
      const delayMs = classification.retryAfterMs === null
        ? exponential + jitter : classification.retryAfterMs;
      if (classification.kind === "secondary" && delayMs > maxSecondaryWaitMs) {
        metrics.deferred = (metrics.deferred || 0) + 1;
        throw new RateLimitDeferredError({
          reason: "secondary-rate-limit",
          resetAt: new Date(now() + delayMs).toISOString(),
          remaining: classification.remaining,
          retryAfterMs: delayMs,
          status: classification.status,
          resource: classification.resource,
          limit: classification.limit,
          used: classification.used,
          metrics: cloneJson(metrics)
        });
      }
      if (retry >= maxRetries) {
        metrics.retryBudgetExhausted = (metrics.retryBudgetExhausted || 0) + 1;
        throw error;
      }
      metrics.retries = (metrics.retries || 0) + 1;
      await sleep(delayMs);
      retry += 1;
    }
  }
}

function checkpointIdentityMatches(checkpoint, identity) {
  return Boolean(checkpoint && identity &&
    checkpoint.schemaVersion === CHECKPOINT_SCHEMA_VERSION &&
    checkpoint.repositoryFullName === identity.repositoryFullName &&
    checkpoint.sourceSha === identity.sourceSha &&
    checkpoint.targetBranchSha === identity.targetBranchSha &&
    checkpoint.eventName === identity.eventName &&
    checkpoint.eventIdentity === identity.eventIdentity &&
    checkpoint.subjectSha === identity.subjectSha);
}

function createQueryCheckpoint(input, identity, options = {}) {
  const now = (options.now || Date.now)();
  const maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : DEFAULT_MAX_AGE_MS;
  const createdAt = input && Date.parse(input.createdAt);
  const valid = checkpointIdentityMatches(input, identity) &&
    input.complete === false && Number.isFinite(createdAt) && now - createdAt <= maxAgeMs &&
    input.entries && typeof input.entries === "object" && !Array.isArray(input.entries);
  const entries = {};
  let invalidCheckpointEntries = 0;
  if (valid) {
    for (const [key, entry] of Object.entries(input.entries).slice(-MAX_CHECKPOINT_ENTRIES)) {
      if (/^[0-9a-f]{64}$/i.test(key) && entry && typeof entry === "object" &&
          entry.result && typeof entry.result === "object" && typeof entry.cachedAt === "string") {
        entries[key] = cloneJson(entry);
      } else {
        invalidCheckpointEntries += 1;
      }
    }
  }
  const metrics = {
    checkpointHits: Object.keys(entries).length,
    checkpointMisses: 0,
    invalidCheckpoint: input && !valid ? 1 : 0,
    invalidCheckpointEntries,
    checkpointPrunedEntries: 0
  };
  return {
    schemaVersion: CHECKPOINT_SCHEMA_VERSION,
    ...cloneJson(identity),
    createdAt: valid ? input.createdAt : new Date(now).toISOString(),
    complete: false,
    entries,
    metrics
  };
}

function serializeQueryCheckpoint(checkpoint, options = {}) {
  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : MAX_CHECKPOINT_BYTES;
  const output = cloneJson(checkpoint);
  let prunedEntries = 0;
  const byteLength = () => Buffer.byteLength(JSON.stringify(output), "utf8");
  while (Object.keys(output.entries || {}).length > MAX_CHECKPOINT_ENTRIES || byteLength() > maxBytes) {
    const keys = Object.keys(output.entries || {});
    if (!keys.length) break;
    delete output.entries[keys[0]];
    prunedEntries += 1;
  }
  output.prunedEntries = (output.prunedEntries || 0) + prunedEntries;
  return JSON.stringify(output);
}

function queryCacheKey(query, variables) {
  return crypto.createHash("sha256")
    .update(String(query) + "\n" + JSON.stringify(variables || {}))
    .digest("hex");
}

function createRateAwareGraphql(graphql, options = {}) {
  if (typeof graphql !== "function") throw new TypeError("A GraphQL function is required.");
  const state = options.checkpoint;
  const metrics = {
    graphqlCalls: 0,
    graphqlAttempts: 0,
    graphqlRetries: 0,
    graphqlCacheHits: 0,
    graphqlCost: 0,
    graphqlRemaining: null,
    graphqlResetAt: null,
    budgetWaits: 0,
    primaryLimitErrors: 0,
    secondaryLimitErrors: 0,
    transientErrors: 0,
    deferred: 0,
    checkpointHits: state && state.metrics ? state.metrics.checkpointHits : 0,
    checkpointMisses: 0,
    checkpointPrunedEntries: state && state.metrics ? state.metrics.checkpointPrunedEntries : 0,
    invalidCheckpoint: state && state.metrics ? state.metrics.invalidCheckpoint : 0,
    invalidCheckpointEntries: state && state.metrics ? state.metrics.invalidCheckpointEntries : 0
  };
  const reserve = Number.isFinite(options.reserve) ? options.reserve : 200;
  const now = options.now || Date.now;
  const entries = state && state.entries ? state.entries : {};
  const getCheckpoint = (complete = false) => ({
    schemaVersion: CHECKPOINT_SCHEMA_VERSION,
    repositoryFullName: state.repositoryFullName,
    sourceSha: state.sourceSha,
    subjectSha: state.subjectSha,
    targetBranchSha: state.targetBranchSha,
    eventName: state.eventName,
    eventIdentity: state.eventIdentity,
    createdAt: state.createdAt,
    complete,
    entries
  });

  const wrapped = async (query, variables) => {
    const key = queryCacheKey(query, variables);
    if (Object.prototype.hasOwnProperty.call(entries, key)) {
      metrics.graphqlCacheHits += 1;
      const replay = cloneJson(entries[key].result);
      if (replay && typeof replay === "object" && replay.rateLimit) {
        metrics.graphqlRemaining = Number.isFinite(Number(replay.rateLimit.remaining))
          ? Number(replay.rateLimit.remaining) : metrics.graphqlRemaining;
        metrics.graphqlResetAt = replay.rateLimit.resetAt || metrics.graphqlResetAt;
        delete replay.rateLimit;
      }
      return replay;
    }
    metrics.checkpointMisses += 1;
    if (metrics.graphqlRemaining !== null && metrics.graphqlRemaining <= reserve) {
      const resetMs = metrics.graphqlResetAt ? Date.parse(metrics.graphqlResetAt) - now() : null;
      const maxWait = Number.isFinite(options.maxPrimaryWaitMs) ? options.maxPrimaryWaitMs : 30000;
      if (resetMs !== null && resetMs <= maxWait) {
        await (options.sleep || defaultSleep)(Math.max(0, resetMs) + 1000);
        metrics.budgetWaits += 1;
        metrics.graphqlRemaining = null;
        metrics.graphqlResetAt = null;
      } else {
        metrics.deferred += 1;
        throw new RateLimitDeferredError({
          reason: "budget-reserve",
          resetAt: metrics.graphqlResetAt,
          remaining: metrics.graphqlRemaining,
          metrics: cloneJson(metrics)
        });
      }
    }
    const retryMetrics = {};
    let result;
    try {
      result = await withRateAwareRetry(() => graphql(query, variables), {
        ...options,
        metrics: retryMetrics
      });
    } catch (error) {
      metrics.graphqlAttempts += retryMetrics.attempts || 0;
      metrics.graphqlRetries += retryMetrics.retries || 0;
      metrics.primaryLimitErrors += retryMetrics.primaryLimitErrors || 0;
      metrics.secondaryLimitErrors += retryMetrics.secondaryLimitErrors || 0;
      metrics.transientErrors += retryMetrics.transientErrors || 0;
      metrics.deferred += retryMetrics.deferred || 0;
      metrics.retryBudgetExhausted = (metrics.retryBudgetExhausted || 0) + (retryMetrics.retryBudgetExhausted || 0);
      throw error;
    }
    metrics.graphqlCalls += 1;
    metrics.graphqlAttempts += retryMetrics.attempts || 0;
    metrics.graphqlRetries += retryMetrics.retries || 0;
    metrics.primaryLimitErrors += retryMetrics.primaryLimitErrors || 0;
    metrics.secondaryLimitErrors += retryMetrics.secondaryLimitErrors || 0;
    metrics.transientErrors += retryMetrics.transientErrors || 0;
    metrics.deferred += retryMetrics.deferred || 0;
    if (result && result.rateLimit) {
      metrics.graphqlCost += Number(result.rateLimit.cost) || 0;
      metrics.graphqlRemaining = Number.isFinite(Number(result.rateLimit.remaining))
        ? Number(result.rateLimit.remaining) : metrics.graphqlRemaining;
      metrics.graphqlResetAt = result.rateLimit.resetAt || metrics.graphqlResetAt;
    }
    entries[key] = { result: cloneJson(result), cachedAt: new Date(now()).toISOString() };
    while (Object.keys(entries).length > MAX_CHECKPOINT_ENTRIES) {
      delete entries[Object.keys(entries)[0]];
      metrics.checkpointPrunedEntries += 1;
    }
    const boundedCheckpoint = JSON.parse(serializeQueryCheckpoint(getCheckpoint(false)));
    for (const existingKey of Object.keys(entries)) {
      if (!Object.prototype.hasOwnProperty.call(boundedCheckpoint.entries, existingKey)) {
        delete entries[existingKey];
        metrics.checkpointPrunedEntries += 1;
      }
    }
    if (typeof options.onCheckpoint === "function") {
      options.onCheckpoint(getCheckpoint(false));
    }
    return result;
  };

  return {
    graphql: wrapped,
    metrics,
    getCheckpoint
  };
}

function createRateAwareRest(rest, options = {}) {
  if (!rest || !rest.actions) return { rest, metrics: {} };
  const metrics = {
    restCalls: 0,
    restAttempts: 0,
    restRetries: 0,
    restRemaining: null,
    restResetAt: null,
    primaryLimitErrors: 0,
    secondaryLimitErrors: 0,
    transientErrors: 0,
    deferred: 0
  };
  const actions = Object.assign({}, rest.actions);
  for (const method of ["getWorkflowRun", "getWorkflowRunAttempt"]) {
    if (typeof rest.actions[method] !== "function") continue;
    actions[method] = async (...args) => {
      const reserve = Number.isFinite(options.restReserve) ? options.restReserve : 100;
      if (metrics.restRemaining !== null && metrics.restRemaining <= reserve) {
        metrics.deferred += 1;
        throw new RateLimitDeferredError({
          reason: "rest-budget-reserve",
          resetAt: metrics.restResetAt,
          remaining: metrics.restRemaining,
          metrics: cloneJson(metrics)
        });
      }
      const retryMetrics = {};
      let response;
      try {
        response = await withRateAwareRetry(
          () => rest.actions[method].apply(rest.actions, args),
          { ...options, metrics: retryMetrics }
        );
      } catch (error) {
        metrics.restAttempts += retryMetrics.attempts || 0;
        metrics.restRetries += retryMetrics.retries || 0;
        metrics.primaryLimitErrors += retryMetrics.primaryLimitErrors || 0;
        metrics.secondaryLimitErrors += retryMetrics.secondaryLimitErrors || 0;
        metrics.transientErrors += retryMetrics.transientErrors || 0;
        metrics.deferred += retryMetrics.deferred || 0;
        throw error;
      }
      metrics.restCalls += 1;
      metrics.restAttempts += retryMetrics.attempts || 0;
      metrics.restRetries += retryMetrics.retries || 0;
      metrics.primaryLimitErrors += retryMetrics.primaryLimitErrors || 0;
      metrics.secondaryLimitErrors += retryMetrics.secondaryLimitErrors || 0;
      metrics.transientErrors += retryMetrics.transientErrors || 0;
      metrics.deferred += retryMetrics.deferred || 0;
      const headers = readHeaders({ headers: response && response.headers });
      if (headers["x-ratelimit-remaining"] !== undefined && headers["x-ratelimit-remaining"] !== null) {
        metrics.restRemaining = Number(headers["x-ratelimit-remaining"]);
      }
      if (headers["x-ratelimit-reset"] !== undefined && headers["x-ratelimit-reset"] !== null) {
        metrics.restResetAt = parseResetAt(headers["x-ratelimit-reset"]);
      }
      return response;
    };
  }
  return { rest: { ...rest, actions }, metrics };
}

module.exports = {
  CHECKPOINT_SCHEMA_VERSION,
  RateLimitDeferredError,
  classifyApiError,
  createQueryCheckpoint,
  serializeQueryCheckpoint,
  withRateAwareRetry,
  createRateAwareGraphql,
  createRateAwareRest
};
