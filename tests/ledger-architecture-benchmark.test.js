"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const benchmark = require("../scripts/benchmark-ledger-architecture.js");

test("ledger representation candidates preserve account/date query and aggregation semantics", () => {
  const records = benchmark.makeTransactions(1440);
  const indexed = benchmark.buildIndexedEnvelope(records);
  const normalized = benchmark.buildNormalized(records);
  const columnar = benchmark.buildColumnar(records);
  const expected = benchmark.queryEnvelopeScan(records, "2026-04-01", "2026-04-30", "Wallet").sort();
  assert.deepEqual(benchmark.queryIndexedEnvelope(indexed, "2026-04-01", "2026-04-30", "Wallet").sort(), expected);
  assert.deepEqual(benchmark.queryNormalized(normalized, "2026-04-01", "2026-04-30", "Wallet").sort(), expected);
  assert.deepEqual(benchmark.queryColumnar(columnar, "2026-04-01", "2026-04-30", "Wallet").sort(), expected);
  const baseline = JSON.stringify([...benchmark.aggregateEnvelope(records)].sort());
  assert.equal(JSON.stringify([...benchmark.aggregateNormalized(normalized)].sort()), baseline);
  assert.equal(JSON.stringify([...benchmark.aggregateColumnar(columnar)].sort()), baseline);
});

test("ledger benchmark covers current, 50k+, and larger synthetic scales", () => {
  const result = benchmark.runBenchmark([1440, 50000, 100000]);
  assert.deepEqual(result.results.map(item => item.transactions), [1440, 50000, 100000]);
  for (const item of result.results) {
    assert.equal(item.semanticAgreement, true);
    assert.equal(item.movements, item.transactions * 2);
    assert.ok(item.serializedBytes.envelope > 0);
    assert.ok(item.serializedBytes.indexedEnvelope > 0);
    assert.ok(item.serializedBytes.normalizedMovements > 0);
    assert.ok(item.serializedBytes.columnar > 0);
    assert.ok(item.accountDateResultCount > 0);
  }
});
