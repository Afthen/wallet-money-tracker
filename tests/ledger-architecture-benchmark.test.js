"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const benchmark = require("../scripts/benchmark-ledger-architecture.js");

test("ledger representation candidates preserve account/date query and aggregation semantics", () => {
  const records = benchmark.makeTransactions(1440);
  assert.equal(records.reduce((sum, record) => sum + record.entries.length, 0), 1991);
  const indexed = benchmark.buildIndexedEnvelope(records);
  const normalized = benchmark.buildNormalized(records);
  const columnar = benchmark.buildColumnar(records);
  const expected = benchmark.queryEnvelopeScan(records, "2026-04-01", "2026-04-30", "Wallet").sort();
  const expectedDate = benchmark.queryEnvelopeScan(records, "2026-04-01", "2026-04-30", null).sort();
  assert.deepEqual(benchmark.queryIndexedEnvelope(indexed, "2026-04-01", "2026-04-30", null).sort(), expectedDate);
  assert.deepEqual(benchmark.queryNormalized(normalized, "2026-04-01", "2026-04-30", null).sort(), expectedDate);
  assert.deepEqual(benchmark.queryColumnar(columnar, "2026-04-01", "2026-04-30", null).sort(), expectedDate);
  assert.deepEqual(benchmark.queryIndexedEnvelope(indexed, "2026-04-01", "2026-04-30", "Wallet").sort(), expected);
  assert.deepEqual(benchmark.queryNormalized(normalized, "2026-04-01", "2026-04-30", "Wallet").sort(), expected);
  assert.deepEqual(benchmark.queryColumnar(columnar, "2026-04-01", "2026-04-30", "Wallet").sort(), expected);
  const baseline = JSON.stringify([...benchmark.aggregateEnvelope(records)].sort());
  assert.equal(benchmark.aggregateEnvelope(records).size, 33);
  assert.equal(JSON.stringify([...benchmark.aggregateNormalized(normalized)].sort()), baseline);
  assert.equal(JSON.stringify([...benchmark.aggregateColumnar(columnar)].sort()), baseline);
});

test("50,000 synthetic transactions preserve bounded query and aggregation parity", () => {
  const records = benchmark.makeTransactions(50000);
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

test("100,000 synthetic transactions preserve indexed date/account queries and ledger summaries", () => {
  const records = benchmark.makeTransactions(100000);
  const indexed = benchmark.buildIndexedEnvelope(records);
  const expected = benchmark.queryEnvelopeScan(records, "2026-04-01", "2026-04-30", "Wallet").sort();
  assert.deepEqual(benchmark.queryIndexedEnvelope(indexed, "2026-04-01", "2026-04-30", "Wallet").sort(), expected);
  const baseline = JSON.stringify([...benchmark.aggregateEnvelope(records)].sort());
  assert.equal(benchmark.aggregateEnvelope(records).size, 33);
  assert.equal(JSON.stringify([...benchmark.aggregateEnvelope(indexed.records)].sort()), baseline);
});
