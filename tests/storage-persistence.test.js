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


test("v4 partition registry migration is atomic and derives metadata without rewriting ledger meaning", () => {
  assert.match(storageSource, /const DB_VERSION = 4;/);
  assert.match(storageSource, /createObjectStore\(PARTITIONS, \{ keyPath: "account" \}\)/);
  assert.match(storageSource, /function migratePartitionRegistry\(upgrade: IDBTransaction\)/);
  assert.match(storageSource, /else if \(oldVersion < 4\)/, "future schema upgrades must not overwrite user-edited partition metadata");
  assert.match(storageSource, /upgrade\.objectStore\(STORE\)\.openCursor\(\)/);
  assert.match(storageSource, /for \(const \\[account, media\\] of observed\)/, "registry membership must come from ledger movements, not the derived summary projection");
  assert.match(storageSource, /hasCash && media\.hasDigital[\s\S]*?"mixed"/);
  assert.match(storageSource, /media\?\.hasDigital \? "digital" : "physical"/);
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
