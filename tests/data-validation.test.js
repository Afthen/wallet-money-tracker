const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { validateBackup, validateTransactionRecord, entryAmount, transactionNet, planBackupRestore, parseLegacyTSV } = require("../js/app.js");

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
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: Array(9).fill(0), digital: "NaN" }] }), /non-negative whole numbers/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: [-1,0,0,0,0,0,0,0,0], digital: 0 }] }), /non-negative whole numbers/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: [0.5,0,0,0,0,0,0,0,0], digital: 0 }] }), /non-negative whole numbers/);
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

test("reconciles the original spreadsheet export to the verified ending balances", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "existing-google-sheets-wallet-money-tracker-plaintext.txt"), "utf8");
  const transactions = parseLegacyTSV(source);
  const balances = {};
  let movements = 0;
  for (const item of transactions) {
    for (const entry of item.entries) {
      movements++;
      balances[entry.account] = (balances[entry.account] || 0) + entryAmount(entry);
    }
  }
  const rounded = Object.fromEntries(Object.entries(balances).map(([name, amount]) => [name, Number(amount.toFixed(2))]));
  const ending = Object.fromEntries(Object.entries(rounded).filter(([, amount]) => amount !== 0));
  assert.equal(transactions.length, 1440);
  assert.equal(movements, 1986);
  assert.equal(Object.keys(balances).length, 33);
  assert.deepEqual(ending, {
    "Wallet": 350,
    "GoTyme GoalSave": 71.42,
    "GCash GSave": 41.16,
    "Coin Purse": 77,
    "Beep": 100,
    "Maribank Wallet": 156.23,
    "Finger Paint Set": 150,
    "ASEAN Coins": 10,
    "GoTyme GoRewards": 0.75,
    "Maya Savings": 117.59
  });
  assert.equal(Object.values(ending).reduce((sum, amount) => sum + amount, 0), 1074.15);
});
