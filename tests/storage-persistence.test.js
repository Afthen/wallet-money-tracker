"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../js/storage.js"), "utf8");
const storageSource = fs.readFileSync(path.join(__dirname, "../src/storage.ts"), "utf8");
const appSource = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");

function loadStorage() {
  const context = {};
  context.globalThis = context;
  vm.runInNewContext(source, context, { filename: "js/storage.js" });
  return context.WalletStorage;
}

test("reports persistent storage unsupported without preventing local use", async () => {
  const result = await loadStorage().requestPersistentStorage(undefined);
  assert.deepEqual({ ...result }, { supported: false, persisted: false });
});

test("does not request persistence again when it is already granted", async () => {
  let persistedCalls = 0;
  let persistCalls = 0;
  const result = await loadStorage().requestPersistentStorage({
    persisted: async () => { persistedCalls++; return true; },
    persist: async () => { persistCalls++; return false; }
  });
  assert.deepEqual({ ...result }, { supported: true, persisted: true });
  assert.equal(persistedCalls, 1);
  assert.equal(persistCalls, 0);
});

test("requests persistent storage and reports a granted result", async () => {
  let persistedCalls = 0;
  let persistCalls = 0;
  const result = await loadStorage().requestPersistentStorage({
    persisted: async () => ++persistedCalls > 1,
    persist: async () => { persistCalls++; return true; }
  });
  assert.deepEqual({ ...result }, { supported: true, persisted: true });
  assert.equal(persistCalls, 1);
  assert.equal(persistedCalls, 2);
});

test("reports a denied persistent-storage request without failing", async () => {
  let persistCalls = 0;
  const result = await loadStorage().requestPersistentStorage({
    persisted: async () => false,
    persist: async () => { persistCalls++; return false; }
  });
  assert.deepEqual({ ...result }, { supported: true, persisted: false });
  assert.equal(persistCalls, 1);
});

test("reports persistence API rejection without failing", async () => {
  const result = await loadStorage().requestPersistentStorage({
    persisted: async () => false,
    persist: async () => { throw new Error("permission unavailable"); }
  });
  assert.deepEqual({ ...result }, { supported: true, persisted: false });
});

test("reports persisted-state query rejection without failing", async () => {
  const result = await loadStorage().requestPersistentStorage({
    persisted: async () => { throw new Error("storage API unavailable"); },
    persist: async () => true
  });
  assert.deepEqual({ ...result }, { supported: true, persisted: false });
});

test("does not make wallet startup wait for the best-effort persistence request", () => {
  const request = appSource.indexOf("void storageFunctions.requestPersistentStorage().then");
  const refresh = appSource.indexOf("await refreshState();", request);
  assert.notEqual(request, -1);
  assert.notEqual(refresh, -1);
  assert.ok(request < refresh);
  assert.doesNotMatch(appSource.slice(request, refresh), /await storageFunctions\.requestPersistentStorage/);
});



test("confirmed reconciliation is an atomic, idempotent ledger operation", () => {
  for (const contract of [
    "export function applyReconciliation(input: ApplyReconciliationInput)",
    "requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META, PARTITIONS], \"readwrite\")",
    "transactions.get(transactionId)",
    "transactions.add(withIndexes(record))",
    "writeSummaryDeltas(tx, deltas)",
    "adjustTransactionCount(tx, 1)",
    "The recorded balance changed after this count was prepared",
    "already_applied",
    "This reconciliation operation ID was already used with a different payload",
    "type: \"reconciliation\"",
    "before: { counts: adjustment.beforeCounts, digitalCents: adjustment.beforeDigitalCents }",
    "after: { counts: adjustment.afterCounts, digitalCents: adjustment.afterDigitalCents }"
  ]) assert.ok(storageSource.includes(contract), "missing atomic reconciliation contract: " + contract);
  assert.ok(source.includes("WalletStorage.applyReconciliation = applyReconciliation"));
  assert.match(storageSource, /partition\.isRetired \|\| partition\.type !== adjustment\.partitionType/);
  assert.match(storageSource, /JSON\.stringify\(prior\.reconciliation\) !== JSON\.stringify\(reconciliation\)/);
  assert.doesNotMatch(storageSource, /transactions\.put\(withIndexes\(record\)\)/);
});

test("reconciliation domain and storage mirrors remain synchronized", () => {
  const domainSource = fs.readFileSync(path.join(__dirname, "../src/cash-reconciliation.ts"), "utf8");
  const domainRuntime = fs.readFileSync(path.join(__dirname, "../js/domain.js"), "utf8");
  assert.match(domainSource, /export function prepareReconciliationAdjustment/);
  assert.match(domainRuntime, /WalletDomain\.prepareReconciliationAdjustment = prepareReconciliationAdjustment/);
  assert.match(domainSource, /Number\.isSafeInteger\(countedDigitalCents\)/);
  assert.match(domainRuntime, /Number\.isSafeInteger\(countedDigitalCents\)/);
  assert.match(storageSource, /WalletDomain\.prepareReconciliationAdjustment/);
  assert.match(source, /WalletDomain\.prepareReconciliationAdjustment/);
});

test("v4 partition registry migration is atomic and derives metadata without rewriting ledger meaning", () => {
  assert.match(storageSource, /const DB_VERSION = 4;/);
  assert.match(storageSource, /createObjectStore\(PARTITIONS, \{ keyPath: "account" \}\)/);
  assert.match(storageSource, /function migratePartitionRegistry\(upgrade: IDBTransaction\)/);
  assert.match(storageSource, /else if \(oldVersion < 4\)/, "future schema upgrades must not overwrite user-edited partition metadata");
  assert.match(storageSource, /upgrade\.objectStore\(STORE\)\.openCursor\(\)/);
  assert.ok(storageSource.includes("for (const [account, media] of observed)"), "registry membership must come from ledger movements, not the derived summary projection");
  assert.match(storageSource, /hasCash && media\.hasDigital[\s\S]*?"mixed"/);
  assert.match(storageSource, /media\.hasDigital \? "digital" : "physical"/);
  assert.match(storageSource, /isHidden: false/);
  assert.match(storageSource, /Number\(entry\.digital \?\? 0\)/, "missing legacy digital values must remain zero");
  assert.match(storageSource, /Number\(count \?\? 0\)/, "missing legacy cash counts must remain zero");
  assert.match(storageSource, /upgrade\.abort\(\)/);
  assert.match(source, /const DB_VERSION = 4;/);
  assert.match(source, /function migratePartitionRegistry\(upgrade\)/);
});

test("partition registry exposes explicit create, read, and guarded metadata update APIs", () => {
  for (const name of ["getPartitions", "createPartition", "updatePartition"]) {
    assert.match(storageSource, new RegExp("export function " + name + "\\b"));
    assert.match(source, new RegExp("WalletStorage\\." + name + " = " + name));
  }
  assert.match(storageSource, /type: PartitionType = "physical"/);
  assert.match(storageSource, /isHidden: false/);
  assert.match(storageSource, /nextType === "physical" && hasDigital/);
  assert.match(storageSource, /nextType === "digital" && hasCash/);
  assert.match(storageSource, /PARTITIONS, ACCOUNT_SUMMARIES/);
});

test("partition retirement is zero-position guarded and keeps registry metadata distinct from visibility", () => {
  for (const contract of [
    "isRetired: boolean",
    "export function retirePartition(account: string)",
    "current.isRetired = true",
    "summary?.counts.some(count => Number(count) !== 0)",
    "summary?.digitalCents",
    "Move the remaining cash and digital balance to zero",
    "reactivateRetiredPartitionsForMovement",
    "unretirePartitionsWithNonZeroPosition",
    "STORE, ACCOUNT_SUMMARIES, META, PARTITIONS"
  ]) assert.ok(storageSource.includes(contract), "missing storage contract: " + contract);
  assert.ok(source.includes("WalletStorage.retirePartition = retirePartition"));
});

test("retired metadata defaults to false for pre-existing v4 records", () => {
  assert.ok(storageSource.includes("isRetired: Boolean(partition.isRetired)"));
  assert.ok(storageSource.includes("isRetired: false"));
  assert.ok(storageSource.includes("const DB_VERSION = 4;"));
});


test("partition retirement exposes explicit reactivation without changing the v4 database version", () => {
  for (const contract of ["export function retirePartition(account: string)","export function reactivatePartition(account: string)","current.isRetired = true","current.isRetired = false","const DB_VERSION = 4;"]) {
    assert.ok(storageSource.includes(contract), "missing retirement contract: " + contract);
  }
  assert.ok(source.includes("WalletStorage.retirePartition = retirePartition"));
  assert.ok(source.includes("WalletStorage.reactivatePartition = reactivatePartition"));
});

test("retired movement comparison ignores metadata edits and checks the actual post-delete position", () => {
  assert.ok(storageSource.includes("function movementSignaturesByAccount("));
  assert.ok(storageSource.includes("signature === before.get(account)"));
  assert.ok(storageSource.includes("function unretirePartitionsWithNonZeroPosition("));
  assert.ok(storageSource.includes("summary?.counts.some(count => Number(count) !== 0)"));
  assert.ok(storageSource.includes("Number(summary?.digitalCents ?? 0) !== 0"));
  assert.equal(storageSource.split("unretirePartitionsWithNonZeroPosition(tx, deltas)").length-1,3);
});
