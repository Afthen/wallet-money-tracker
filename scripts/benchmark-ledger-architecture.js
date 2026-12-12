"use strict";

const { performance } = require("node:perf_hooks");
const v8 = require("node:v8");

const DENOMINATIONS = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
const ACCOUNTS = Array.from({ length: 33 }, (_, index) => index === 0 ? "Wallet" : "Synthetic partition " + String(index + 1).padStart(2, "0"));
const DAY_MS = 86400000;
const DAY_ZERO = Date.UTC(2026, 0, 1);

function dateFor(index) {
  const date = new Date(DAY_ZERO + (index % 730) * DAY_MS);
  return date.toISOString().slice(0, 10);
}
function accountDateKey(account, dateKey) {
  return encodeURIComponent(account) + "|" + dateKey;
}
function makeTransactions(count) {
  const records = new Array(count);
  for (let i = 0; i < count; i++) {
    const date = dateFor(i);
    const from = ACCOUNTS[i % ACCOUNTS.length];
    const to = ACCOUNTS[(i + 1 + (i % 3)) % ACCOUNTS.length];
    const denomination = i % DENOMINATIONS.length;
    const units = (i % 4) + 1;
    const digitalCents = (i % 50000) + 1;
    const counts = Array(DENOMINATIONS.length).fill(0);
    counts[denomination] = units;
    const opposite = counts.map(value => -value);
    const digital = digitalCents / 100;
    const value = units * DENOMINATIONS[denomination] + digital;
    const direction = i % 2 === 0 ? 1 : -1;
    const entries = [{ account: from, counts: counts.map(count => count * direction), digital: digital * direction, amount: value * direction }];
    if (i % 50 < 19) entries.push({ account: to, counts: opposite.map(count => count * direction), digital: -digital * direction, amount: -value * direction });
    records[i] = {
      id: "synthetic-" + i,
      date,
      description: "Synthetic transaction " + (i % 97),
      imported: i % 4 === 0,
      createdAt: i % 4 === 0 ? undefined : new Date(DAY_ZERO + i * 1000).toISOString(),
      entries
    };
  }
  return records;
}
function addIndex(map, key, value) {
  let values = map.get(key);
  if (!values) map.set(key, values = []);
  values.push(value);
}
function buildIndexedEnvelope(records) {
  const dateIndex = new Map();
  const accountDateIndex = new Map();
  const indexed = records.map((record, index) => {
    const dateKey = record.date;
    const accountDateKeys = [...new Set(record.entries.map(entry => accountDateKey(entry.account, dateKey)))];
    addIndex(dateIndex, dateKey, index);
    for (const key of accountDateKeys) addIndex(accountDateIndex, key, index);
    return { ...record, dateKey, accountDateKeys };
  });
  return { records: indexed, dateIndex, accountDateIndex };
}
function buildNormalized(records) {
  const transactions = records.map(record => ({
    id: record.id, date: record.date, dateKey: record.date,
    description: record.description, imported: record.imported, createdAt: record.createdAt
  }));
  const movements = [];
  const dateIndex = new Map();
  const accountDateIndex = new Map();
  records.forEach((record, transactionIndex) => record.entries.forEach((entry, ordinal) => {
    const index = movements.length;
    movements.push({ transactionIndex, ordinal, transactionId: record.id, dateKey: record.date,
      account: entry.account, counts: entry.counts, digital: entry.digital });
    addIndex(dateIndex, record.date, index);
    addIndex(accountDateIndex, accountDateKey(entry.account, record.date), index);
  }));
  return { transactions, movements, dateIndex, accountDateIndex };
}
function buildColumnar(records) {
  const accountIds = new Map(ACCOUNTS.map((name, index) => [name, index]));
  const movementCount = records.reduce((sum, record) => sum + record.entries.length, 0);
  const transactionIndex = new Uint32Array(movementCount);
  const accountIndex = new Uint16Array(movementCount);
  const denominationCounts = new Float64Array(movementCount * DENOMINATIONS.length);
  const digitalCents = new Float64Array(movementCount);
  const dateIndex = new Map();
  const accountDateIndex = new Map();
  let movementIndex = 0;
  records.forEach((record, txIndex) => {
    addIndex(dateIndex, record.date, txIndex);
    record.entries.forEach(entry => {
      transactionIndex[movementIndex] = txIndex;
      accountIndex[movementIndex] = accountIds.get(entry.account);
      entry.counts.forEach((count, denomination) => { denominationCounts[movementIndex * DENOMINATIONS.length + denomination] = count; });
      digitalCents[movementIndex] = Math.round(entry.digital * 100);
      addIndex(accountDateIndex, accountDateKey(entry.account, record.date), txIndex);
      movementIndex++;
    });
  });
  return {
    transactions: records.map(record => ({ id: record.id, date: record.date, description: record.description })),
    accounts: ACCOUNTS.slice(), transactionIndex, accountIndex, denominationCounts, digitalCents,
    dateIndex, accountDateIndex
  };
}
function keysInRange(map, start, end, account) {
  const result = [];
  for (const [key, indexes] of map) {
    const split = key.lastIndexOf("|");
    const date = account ? key.slice(split + 1) : key;
    if (date >= start && date <= end && (!account || key.startsWith(encodeURIComponent(account) + "|"))) result.push(...indexes);
  }
  return result;
}
function queryEnvelopeScan(records, start, end, account) {
  return records.filter(record => record.date >= start && record.date <= end &&
    (!account || record.entries.some(entry => entry.account === account))).map(record => record.id);
}
function queryIndexedEnvelope(model, start, end, account) {
  const indexes = keysInRange(account ? model.accountDateIndex : model.dateIndex, start, end, account);
  return [...new Set(indexes)].map(index => model.records[index].id);
}
function queryNormalized(model, start, end, account) {
  const indexes = keysInRange(account ? model.accountDateIndex : model.dateIndex, start, end, account);
  const transactionIndexes = new Set(indexes.map(index => account ? model.movements[index].transactionIndex : model.movements[index].transactionIndex));
  return [...transactionIndexes].map(index => model.transactions[index].id);
}
function queryColumnar(model, start, end, account) {
  const indexes = keysInRange(account ? model.accountDateIndex : model.dateIndex, start, end, account);
  return [...new Set(indexes)].map(index => model.transactions[index].id);
}
function aggregateEnvelope(records) {
  const accounts = new Map();
  for (const record of records) for (const entry of record.entries) {
    let value = accounts.get(entry.account);
    if (!value) accounts.set(entry.account, value = { counts: Array(9).fill(0), digitalCents: 0 });
    for (let i = 0; i < 9; i++) value.counts[i] += entry.counts[i];
    value.digitalCents += Math.round(entry.digital * 100);
  }
  return accounts;
}
function aggregateNormalized(model) {
  const accounts = new Map();
  for (const entry of model.movements) {
    let value = accounts.get(entry.account);
    if (!value) accounts.set(entry.account, value = { counts: Array(9).fill(0), digitalCents: 0 });
    for (let i = 0; i < 9; i++) value.counts[i] += entry.counts[i];
    value.digitalCents += Math.round(entry.digital * 100);
  }
  return accounts;
}
function aggregateColumnar(model) {
  const accounts = new Map();
  for (let movement = 0; movement < model.transactionIndex.length; movement++) {
    const name = model.accounts[model.accountIndex[movement]];
    let value = accounts.get(name);
    if (!value) accounts.set(name, value = { counts: Array(9).fill(0), digitalCents: 0 });
    for (let i = 0; i < 9; i++) value.counts[i] += model.denominationCounts[movement * 9 + i];
    value.digitalCents += model.digitalCents[movement];
  }
  return accounts;
}
function measure(fn, iterations = 5) {
  fn();
  const values = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    fn();
    values.push(performance.now() - start);
  }
  values.sort((a, b) => a - b);
  return Number(values[Math.floor(values.length / 2)].toFixed(3));
}
function serializedBytes(value) {
  return v8.serialize(value).byteLength;
}
function sameIds(left, right) {
  return left.length === right.length && left.every(id => right.includes(id));
}
function runBenchmark(scales = [1440, 50000, 100000]) {
  const results = [];
  for (const count of scales) {
    const buildStart = performance.now();
    const records = makeTransactions(count);
    const envelopeBuildMs = performance.now() - buildStart;
    const indexedStart = performance.now();
    const indexed = buildIndexedEnvelope(records);
    const indexedBuildMs = performance.now() - indexedStart;
    const normalizedStart = performance.now();
    const normalized = buildNormalized(records);
    const normalizedBuildMs = performance.now() - normalizedStart;
    const columnarStart = performance.now();
    const columnar = buildColumnar(records);
    const columnarBuildMs = performance.now() - columnarStart;
    const start = "2026-04-01", end = "2026-04-30", account = "Wallet";
    const expected = queryEnvelopeScan(records, start, end, account).sort();
    const dateExpected = queryEnvelopeScan(records, start, end, null).sort();
    const query = {
      envelopeScan: measure(() => queryEnvelopeScan(records, start, end, account)),
      indexedEnvelope: measure(() => queryIndexedEnvelope(indexed, start, end, account)),
      normalizedMovements: measure(() => queryNormalized(normalized, start, end, account)),
      columnar: measure(() => queryColumnar(columnar, start, end, account))
    };
    const dateQuery = {
      envelopeScan: measure(() => queryEnvelopeScan(records, start, end, null)),
      indexedEnvelope: measure(() => queryIndexedEnvelope(indexed, start, end, null)),
      normalizedMovements: measure(() => queryNormalized(normalized, start, end, null)),
      columnar: measure(() => queryColumnar(columnar, start, end, null))
    };
    const aggregates = {
      envelope: aggregateEnvelope(records),
      normalized: aggregateNormalized(normalized),
      columnar: aggregateColumnar(columnar)
    };
    const expectedAggregate = JSON.stringify([...aggregates.envelope].sort());
    if (JSON.stringify([...aggregates.normalized].sort()) !== expectedAggregate ||
        JSON.stringify([...aggregates.columnar].sort()) !== expectedAggregate) {
      throw new Error("Candidate ledger representations disagree on derived account composition.");
    }
    const resultsForScale = {
      transactions: count,
      movements: normalized.movements.length,
      buildMs: {
        envelope: Number(envelopeBuildMs.toFixed(3)),
        indexedEnvelope: Number(indexedBuildMs.toFixed(3)),
        normalizedMovements: Number(normalizedBuildMs.toFixed(3)),
        columnar: Number(columnarBuildMs.toFixed(3))
      },
      serializedBytes: {
        envelope: serializedBytes(records),
        indexedEnvelope: serializedBytes(indexed.records),
        normalizedMovements: serializedBytes({ transactions: normalized.transactions, movements: normalized.movements }),
        columnar: serializedBytes({
          transactions: columnar.transactions, accounts: columnar.accounts,
          transactionIndex: columnar.transactionIndex, accountIndex: columnar.accountIndex,
          denominationCounts: columnar.denominationCounts, digitalCents: columnar.digitalCents
        })
      },
      dateQueryMedianMs: dateQuery,
      accountDateQueryMedianMs: query,
      dateResultCount: dateExpected.length,
      fullAggregationMedianMs: {
        envelope: measure(() => aggregateEnvelope(records)),
        normalizedMovements: measure(() => aggregateNormalized(normalized)),
        columnar: measure(() => aggregateColumnar(columnar))
      },
      accountDateResultCount: expected.length,
      semanticAgreement: true
    };
    results.push(resultsForScale);
  }
  return {
    environment: { node: process.version, platform: process.platform, arch: process.arch },
    methodology: "Node/V8 structured-serialization byte proxy; chronological deterministic dates; in-memory candidate query/aggregation medians after one warm-up and five measured iterations. This is not a browser IndexedDB benchmark.",
    results
  };
}
if (require.main === module) {
  process.stdout.write("LEDGER_ARCHITECTURE_BENCHMARK " + JSON.stringify(runBenchmark()) + "\n");
}
module.exports = { runBenchmark, makeTransactions, buildIndexedEnvelope, buildNormalized, buildColumnar,
  queryEnvelopeScan, queryIndexedEnvelope, queryNormalized, queryColumnar, aggregateEnvelope,
  aggregateNormalized, aggregateColumnar };
