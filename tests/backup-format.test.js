"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const domain = require("../js/domain.js");
const denominations = [1000,500,200,100,50,20,10,5,1];
function syntheticRecord(id, index = 0) {
  return {
    id, date: "2026-12-" + String(index % 28 + 1).padStart(2, "0"), description: "Synthetic transfer " + (index % 9),
    imported: index % 3 === 0, createdAt: "2026-12-12T00:00:00.000Z",
    ...(index % 3 === 0 ? { sourceRow: index + 2, sourceNetAmount: 0 } : {}),
    entries: [
      { account: index % 2 ? "Wallet" : "Travel envelope", counts: [0,0,0,0,1,0,0,0,0], digital: 12.34, amount: 62.34, sourceAmount: 62.34 },
      { account: "Bank", counts: [0,0,0,0,0,0,-5,0,0], digital: -12.34, amount: -62.34, sourceAmount: -62.34 }
    ]
  };
}
test("v2 round trip preserves grouped movements, account dictionary, precision, and source metadata", () => {
  const source = [syntheticRecord("synthetic-a", 0), syntheticRecord("synthetic-b", 1)];
  const payload = domain.createBackupV2(source, "2026-12-12T00:00:00.000Z", denominations);
  const restored = domain.validateBackup(payload, denominations);
  assert.deepEqual(payload.accounts, ["Travel envelope", "Bank", "Wallet"]);
  assert.deepEqual(restored, source.map(item => domain.validateTransactionRecord(item, denominations)));
  assert.equal(restored[0].entries[0].sourceAmount, 62.34);
  assert.equal(restored[0].sourceRow, 2);
  assert.equal(restored[0].sourceNetAmount, 0);
  assert.equal(restored[1].entries[0].digital, 12.34);
});
test("large synthetic histories round-trip with a bounded account dictionary", () => {
  const source = Array.from({ length: 1500 }, (_, index) => syntheticRecord("synthetic-" + index, index));
  const payload = domain.createBackupV2(source, "2026-12-12T00:00:00.000Z", denominations);
  const restored = domain.validateBackup(payload, denominations);
  assert.equal(restored.length, 1500);
  assert.deepEqual(payload.accounts, ["Travel envelope", "Bank", "Wallet"]);
  assert.equal(restored[1499].id, "synthetic-1499");
});
test("zero-net denomination exchanges remain present and unchanged", () => {
  const record = { id: "cash-exchange", date: "2026-12-12", description: "Change denominations", entries: [
    { account: "Wallet", counts: [0,0,0,0,1,0,0,0,0], digital: 0 },
    { account: "Wallet", counts: [0,0,0,0,0,0,-5,0,0], digital: 0 }
  ] };
  const restored = domain.validateBackup(domain.createBackupV2([record], "now", denominations), denominations);
  assert.equal(restored[0].entries.length, 2);
  assert.equal(restored[0].entries.reduce((sum, entry) => sum + entry.amount, 0), 0);
  assert.deepEqual(restored[0].entries.map(entry => entry.counts), record.entries.map(entry => entry.counts));
});
test("gzip envelope round-trips compact JSON and v1 is rejected", () => {
  const payload = domain.createBackupV2([syntheticRecord("gzip-test")], "now", denominations);
  const compressed = zlib.gzipSync(Buffer.from(JSON.stringify(payload)));
  assert.equal(JSON.parse(zlib.gunzipSync(compressed).toString("utf8")).version, 2);
  assert.throws(() => domain.validateBackup({ app: "Wallet Money Tracker", version: 1, transactions: [] }, denominations), /version 2/);
});
test("validator rejects malformed dictionaries, tuples, indices, duplicate IDs, and unsafe values", () => {
  const duplicate = domain.createBackupV2([syntheticRecord("duplicate"), syntheticRecord("duplicate", 1)], "now", denominations);
  assert.throws(() => domain.validateBackup(duplicate, denominations), /duplicate transaction ids/);
  const base = domain.createBackupV2([syntheticRecord("valid")], "now", denominations);
  assert.throws(() => domain.validateBackup({ ...base, accounts: ["Wallet", "Wallet"] }, denominations), /duplicate account dictionary/);
  const badIndex = structuredClone(base); badIndex.transactions[0][7][0][0] = 99;
  assert.throws(() => domain.validateBackup(badIndex, denominations), /invalid account dictionary index/);
  const badTuple = structuredClone(base); badTuple.transactions[0][7][0].pop();
  assert.throws(() => domain.validateBackup(badTuple, denominations), /exactly four fields/);
  const badDigital = structuredClone(base); badDigital.transactions[0][7][0][2] = 0.001;
  assert.throws(() => domain.validateBackup(badDigital, denominations), /whole cents/);
  const badCounts = structuredClone(base); badCounts.transactions[0][7][0][1][0] = Number.MAX_SAFE_INTEGER;
  assert.throws(() => domain.validateBackup(badCounts, denominations), /safe integer range/);
});
test("synthetic benchmark measures verbose, compact, and gzip bytes", () => {
  const source = Array.from({ length: 1000 }, (_, index) => syntheticRecord("benchmark-" + index, index));
  const verbose = JSON.stringify({ app: "Wallet Money Tracker", version: 1, exportedAt: "2026-12-12T00:00:00.000Z", transactions: source }, null, 2);
  const compact = JSON.stringify(domain.createBackupV2(source, "2026-12-12T00:00:00.000Z", denominations));
  const gzip = zlib.gzipSync(Buffer.from(compact));
  const result = { transactions: source.length, verboseJsonBytes: Buffer.byteLength(verbose), compactV2JsonBytes: Buffer.byteLength(compact), gzipV2Bytes: gzip.byteLength };
  process.stdout.write("BACKUP_SIZE_BENCHMARK " + JSON.stringify(result) + "\n");
  assert.ok(result.compactV2JsonBytes < result.verboseJsonBytes);
  assert.ok(result.gzipV2Bytes < result.compactV2JsonBytes);
});
