"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyApiError, withRateAwareRetry } = require("../scripts/github-api-budget");

function rateLimitError(headers, status = 403, message = "API rate limit exceeded") {
  const error = new Error(message);
  error.status = status;
  error.response = { status, headers };
  return error;
}

test("classifies primary API limits with the exact response quota headers", () => {
  const error = rateLimitError({
    "x-ratelimit-limit": "5000",
    "x-ratelimit-used": "5000",
    "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": "2000",
    "x-ratelimit-resource": "graphql"
  });
  const result = classifyApiError(error, 1000000);
  assert.equal(result.kind, "primary");
  assert.equal(result.status, 403);
  assert.equal(result.limit, 5000);
  assert.equal(result.used, 5000);
  assert.equal(result.remaining, 0);
  assert.equal(result.resource, "graphql");
  assert.equal(result.resetAt, "1970-01-01T00:33:20.000Z");
});

test("classifies secondary limits separately and preserves retry metadata", () => {
  const error = rateLimitError({
    "retry-after": "120",
    "x-ratelimit-limit": "5000",
    "x-ratelimit-used": "200",
    "x-ratelimit-remaining": "4800",
    "x-ratelimit-resource": "core"
  }, 403, "You have exceeded a secondary rate limit");
  const result = classifyApiError(error, 1000000);
  assert.equal(result.kind, "secondary");
  assert.equal(result.status, 403);
  assert.equal(result.retryAfterMs, 120000);
  assert.equal(result.limit, 5000);
  assert.equal(result.used, 200);
  assert.equal(result.remaining, 4800);
  assert.equal(result.resource, "core");
});

test("deferred errors retain the failed response quota metadata, not only stale prior metrics", async () => {
  const error = rateLimitError({
    "x-ratelimit-limit": "5000",
    "x-ratelimit-used": "5000",
    "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": "2000",
    "x-ratelimit-resource": "graphql"
  });
  await assert.rejects(
    withRateAwareRetry(() => Promise.reject(error), {
      now: () => 1000000,
      sleep: async () => {},
      maxPrimaryWaitMs: 30000,
      metrics: {}
    }),
    deferred => {
      assert.equal(deferred.code, "RATE_LIMIT_DEFERRED");
      assert.equal(deferred.reason, "primary-rate-limit");
      assert.equal(deferred.status, 403);
      assert.deepEqual(deferred.rateLimit, {
        resource: "graphql",
        limit: 5000,
        used: 5000,
        remaining: 0,
        resetAt: "1970-01-01T00:33:20.000Z"
      });
      return true;
    }
  );
});
