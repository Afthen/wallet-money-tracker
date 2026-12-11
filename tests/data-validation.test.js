const test = require("node:test");
const assert = require("node:assert/strict");
const { validateBackup, validateTransactionRecord, entryAmount, transactionNet, planBackupRestore } = require("../js/app.js");

const validRecord = (overrides = {}) => ({
  id: "t-1",
  date: "2026-12-11",
  description: "Transfer",
  entries: [
    { account: "Cash envelope / travel", counts: [0,0,0,0,1,0,0,0,0], digital: 12.5, amount: 62.5 },
    { account: "Bank", counts: [0,0,0,0,0,0,0,0,0], digital: -62.5, amount: -62.5 }
  ],
  imported: false,
  createdAt: "2026-12-11T00:00:00.000Z",
  ...overrides
});

test("accepts supported backup and preserves arbitrary partition names and grouped movements", () => {
  const records = validateBackup({ app: "Wallet Money Tracker", version: 1, transactions: [validRecord()] });
  assert.equal(records.length, 1);
  assert.equal(records[0].entries[0].account, "Cash envelope / travel");
  assert.equal(records[0].entries.length, 2);
  assert.equal(records[0].entries[0].amount, 62.5);
  assert.equal(transactionNet(records[0]), 0);
});

test("rejects unsupported backup schema", () => {
  assert.throws(() => validateBackup({ app: "Other", version: 1, transactions: [] }), /supported/);
  assert.throws(() => validateBackup({ app: "Wallet Money Tracker", version: 2, transactions: [] }), /supported/);
  assert.throws(() => validateBackup({ app: "Wallet Money Tracker", version: 1, transactions: {} }), /supported/);
});

test("rejects duplicate transaction ids before restore can write anything", () => {
  assert.throws(() => validateBackup({ app: "Wallet Money Tracker", version: 1, transactions: [validRecord(), validRecord()] }), /duplicate/);
});

test("rejects missing fields, malformed denominations, and non-finite amounts", () => {
  assert.throws(() => validateTransactionRecord({ ...validRecord(), description: " " }), /description/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: [1], digital: 0 }] }), /nine/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: Array(9).fill(0), digital: "NaN" }] }), /finite/);
});

test("recalculates movement amounts from denomination counts and digital amount", () => {
  const record = validateTransactionRecord(validRecord());
  assert.equal(entryAmount(record.entries[0]), 62.5);
  assert.equal(record.entries[1].amount, -62.5);
  assert.equal(transactionNet(record), 0);
});

test("preserves imported history metadata during validation", () => {
  const imported = validRecord({ imported: true, sourceRow: 27, sourceNetAmount: 40 });
  const checked = validateTransactionRecord(imported);
  assert.equal(checked.imported, true);
  assert.equal(checked.sourceRow, 27);
  assert.equal(checked.sourceNetAmount, 40);
});

test("restore planning skips identical ids and adds only new records", () => {
  const existing = [validRecord()];
  const incoming = [validRecord(), validRecord({ id: "t-2", description: "New entry" })];
  const plan = planBackupRestore(existing, incoming);
  assert.equal(plan.skipped, 1);
  assert.deepEqual(plan.toAdd.map(record => record.id), ["t-2"]);
});

test("restore planning rejects conflicting ids without producing a write plan", () => {
  const existing = [validRecord()];
  const conflict = validRecord({ description: "Different transaction" });
  assert.throws(() => planBackupRestore(existing, [conflict]), /id conflict/);
});
