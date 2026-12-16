"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const runtime = fs.readFileSync(path.join(__dirname, "../js/transaction-controller.js"), "utf8");
const movement = (account, digital = 0) => ({
  account, counts: [0, 0, 0, 0, 0, 0, 0, 0, 0], digital, amount: digital
});
const record = (id, description = "Test", date = "2026-12-13", entries = [movement("Wallet", 10)]) => ({
  id, description, date, entries, imported: true, sourceRow: 12
});

function createHarness(options = {}) {
  const stored = new Map((options.records || []).map(item => [item.id, item]));
  const calls = { saves: [], deletes: [], restores: [], refreshes: 0, confirmations: [], created: [], merged: [], validated: [] };
  const dependencies = {
    createTransactionRecord(id, date, description, entries, createdAt) {
      const item = { id, date, description, entries: Array.from(entries), createdAt, imported: false };
      calls.created.push(item);
      return item;
    },
    mergeEditedTransaction(current, description, date, entries) {
      const item = { ...current, description, date, entries: Array.from(entries) };
      calls.merged.push(item);
      return item;
    },
    validateTransactionRecord(item) {
      calls.validated.push(item);
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !Array.isArray(item.entries)) throw new Error("invalid transaction");
      return item;
    },
    buildTransfer(source, destination, amount, medium) {
      if (!String(source).trim() || !String(destination).trim() || source === destination) throw new Error("invalid transfer");
      const value = Number(amount);
      if (!Number.isFinite(value) || value <= 0) throw new Error("invalid amount");
      if (medium === "cash") {
        const counts = Array(9).fill(0);
        counts[8] = value;
        return [
          { account: String(source), counts: counts.map(count => -count), digital: 0, amount: -value },
          { account: String(destination), counts, digital: 0, amount: value }
        ];
      }
      if (medium !== "digital") throw new Error("invalid medium");
      return [movement(String(source), -value), movement(String(destination), value)];
    },
    hasMonetaryValues: movements => movements.some(item => item.digital !== 0 || item.counts.some(value => value !== 0)),
    getTransaction: async id => stored.get(id) || null,
    saveTransaction: async item => { calls.saves.push(item); stored.set(item.id, item); },
    deleteTransaction: async id => { calls.deletes.push(id); stored.delete(id); },
    restoreDeletedTransaction: async item => { calls.restores.push(item); stored.set(item.id, item); },
    refreshState: async () => { calls.refreshes += 1; },
    confirm: message => { calls.confirmations.push(message); return options.confirm !== false; },
    now: () => "2026-12-13T00:00:00.000Z",
    createId: () => "generated-id"
  };
  const context = {};
  vm.runInNewContext(runtime, context, { filename: "transaction-controller.js" });
  return { controller: context.WalletTransactionController.create(dependencies), calls, stored };
}

test("creates validated transaction through domain adapter and refreshes only after save", async () => {
  const h = createHarness();
  const entries = [movement("Wallet", 12.5)];
  const item = await h.controller.createTransaction({ date: "2026-12-13", description: "  Lunch  ", movements: entries });
  assert.equal(item.id, "generated-id");
  assert.equal(item.description, "Lunch");
  assert.equal(item.createdAt, "2026-12-13T00:00:00.000Z");
  assert.deepEqual(h.calls.saves, [item]);
  assert.equal(h.calls.refreshes, 1);
});

test("rejects empty or malformed transaction boundary values before persistence", async () => {
  const h = createHarness();
  await assert.rejects(h.controller.createTransaction({ date: "2026-12-13", description: " ", movements: [movement("Wallet", 1)] }), /description/);
  await assert.rejects(h.controller.createTransaction({ date: "", description: "Lunch", movements: [movement("Wallet", 1)] }), /date/);
  await assert.rejects(h.controller.createTransaction({ date: "2026-12-13", description: "Lunch", movements: [] }), /at least one/);
  await assert.rejects(h.controller.createTransaction({ date: "2026-12-13", description: "Lunch", movements: [movement("Wallet", 0)] }), /Enter a cash denomination or digital amount/);
  assert.equal(h.calls.saves.length, 0);
  assert.equal(h.calls.refreshes, 0);
});

test("edits preserve source metadata through the domain merge operation", async () => {
  const current = record("existing");
  const h = createHarness({ records: [current] });
  const updated = await h.controller.editTransaction("existing", "  Updated  ", "2026-12-12", [movement("Wallet", 15)]);
  assert.equal(updated.description, "Updated");
  assert.equal(updated.sourceRow, 12);
  assert.equal(updated.imported, true);
  assert.equal(h.calls.merged.length, 1);
  assert.equal(h.calls.saves.length, 1);
  assert.equal(h.calls.refreshes, 1);
});

test("editing a missing transaction does not write or refresh", async () => {
  const h = createHarness();
  assert.equal(await h.controller.editTransaction("missing", "Updated", "2026-12-13", [movement("Wallet", 1)]), null);
  assert.equal(h.calls.saves.length, 0);
  assert.equal(h.calls.refreshes, 0);
});

test("delete requires confirmation and returns the exact record for undo", async () => {
  const item = record("delete-me");
  const h = createHarness({ records: [item] });
  assert.equal(await h.controller.deleteTransaction("delete-me"), item);
  assert.deepEqual(h.calls.deletes, ["delete-me"]);
  assert.equal(h.stored.has("delete-me"), false);
  assert.equal(h.calls.refreshes, 1);
  assert.match(h.calls.confirmations[0], /Test/);
});

test("cancelled delete leaves persistence untouched", async () => {
  const item = record("keep");
  const h = createHarness({ records: [item], confirm: false });
  assert.equal(await h.controller.deleteTransaction("keep"), null);
  assert.equal(h.calls.deletes.length, 0);
  assert.equal(h.calls.refreshes, 0);
  assert.equal(h.stored.has("keep"), true);
});

test("undo validates the record before restoring and refreshing", async () => {
  const item = record("undo");
  const h = createHarness();
  await h.controller.restoreDeletedTransaction(item);
  assert.deepEqual(h.calls.validated, [item]);
  assert.deepEqual(h.calls.restores, [item]);
  assert.equal(h.stored.has("undo"), true);
  assert.equal(h.calls.refreshes, 1);
});

test("guided transfer preserves neutrality and refuses replacement of valued movements when cancelled", () => {
  const h = createHarness({ confirm: false });
  const transfer = h.controller.prepareGuidedTransfer("Cash", "Bank", "20.00", "digital", []);
  assert.equal(transfer.length, 2);
  assert.equal(transfer[0].digital + transfer[1].digital, 0);
  const cashTransfer = h.controller.prepareGuidedTransfer("Cash", "Bank", "20", "cash", []);
  assert.equal(cashTransfer[0].counts[8] + cashTransfer[1].counts[8], 0);
  assert.equal(cashTransfer[0].digital + cashTransfer[1].digital, 0);
  assert.equal(h.calls.confirmations.length, 0);
  const cancelled = h.controller.prepareGuidedTransfer("Cash", "Bank", "20.00", "digital", [movement("Existing", 5)]);
  assert.equal(cancelled, null);
  assert.equal(h.calls.confirmations.length, 1);
});

test("guided transfer rejects invalid values without mutating application state", () => {
  const h = createHarness();
  assert.throws(() => h.controller.prepareGuidedTransfer("Cash", "Cash", 10, "digital", []), /invalid transfer/);
  assert.throws(() => h.controller.prepareGuidedTransfer("Cash", "Bank", 0, "digital", []), /invalid amount/);
  assert.equal(h.calls.saves.length, 0);
  assert.equal(h.calls.refreshes, 0);
});

test("missing delete target is a no-op without confirmation or refresh", async () => {
  const h = createHarness();
  assert.equal(await h.controller.deleteTransaction("missing"), null);
  assert.equal(h.calls.confirmations.length, 0);
  assert.equal(h.calls.deletes.length, 0);
  assert.equal(h.calls.refreshes, 0);
});

test("failed persistence never triggers a state refresh", async () => {
  const failed = createHarness();
  const dependencies = {
    createTransactionRecord: (...args) => ({ id: args[0], date: args[1], description: args[2], entries: args[3] }),
    mergeEditedTransaction: (current, description, date, entries) => ({ ...current, description, date, entries }),
    validateTransactionRecord: item => item,
    buildTransfer: () => [],
    hasMonetaryValues: movements => movements.some(item => item.digital !== 0 || item.counts.some(value => value !== 0)),
    getTransaction: async () => record("existing"),
    saveTransaction: async () => { throw new Error("storage unavailable"); },
    deleteTransaction: async () => { throw new Error("storage unavailable"); },
    restoreDeletedTransaction: async () => { throw new Error("storage unavailable"); },
    refreshState: async () => { failed.calls.refreshes += 1; },
    confirm: () => true,
    now: () => "2026-12-13T00:00:00.000Z",
    createId: () => "new"
  };
  const context = {};
  vm.runInNewContext(runtime, context, { filename: "transaction-controller.js" });
  const controller = context.WalletTransactionController.create(dependencies);
  await assert.rejects(controller.createTransaction({ date: "2026-12-13", description: "Lunch", movements: [movement("Wallet", 1)] }), /storage unavailable/);
  await assert.rejects(controller.editTransaction("existing", "Updated", "2026-12-13", [movement("Wallet", 2)]), /storage unavailable/);
  await assert.rejects(controller.deleteTransaction("existing"), /storage unavailable/);
  await assert.rejects(controller.restoreDeletedTransaction(record("undo")), /storage unavailable/);
  assert.equal(failed.calls.refreshes, 0);
});

test("undo rejects malformed records before invoking storage", async () => {
  const h = createHarness();
  await assert.rejects(h.controller.restoreDeletedTransaction({ id: 12, entries: [] }), /invalid transaction/);
  assert.equal(h.calls.restores.length, 0);
  assert.equal(h.calls.refreshes, 0);
});
