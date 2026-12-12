"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const runtime = fs.readFileSync(path.join(__dirname, "../js/backup-controller.js"), "utf8");
const record = (id, date, imported = false) => ({ id, date, description: "Test " + id, entries: [], imported });
function createHarness(options = {}) {
  let stored = (options.existing || []).slice();
  const calls = { blobs: [], anchors: [], appended: [], scheduled: [], revoked: [], commits: [], legacyFlags: [], transactionSets: [], renders: 0, toasts: [], confirmations: [], validations: 0 };
  const anchor = { href: "", download: "", clicked: false, removed: false, click() { this.clicked = true; }, remove() { this.removed = true; } };
  const dependencies = {
    getTransactions: () => options.currentTransactions || stored,
    getAllTransactions: async () => stored.slice(),
    getMeta: async key => { calls.metaKey = key; return options.importComplete || false; },
    validateBackup: data => { calls.validations += 1; if (options.validationError) throw options.validationError; return Array.from(data.transactions || []); },
    planBackupRestore: (existing, incoming) => { const toAdd = Array.from(incoming).filter(item => !existing.some(current => current.id === item.id)); return { toAdd }; },
    commitBackupRestore: async (items, importComplete, hasHistoricalData, restoredCount) => { calls.commits.push({ items: Array.from(items), importComplete, hasHistoricalData, restoredCount }); if (options.commitError) throw options.commitError; stored = stored.concat(Array.from(items)); },
    setNeedsLegacyImport: value => calls.legacyFlags.push(value),
    setTransactions: items => calls.transactionSets.push(Array.from(items)),
    sortTransactions: items => Array.from(items).sort((a, b) => a.date.localeCompare(b.date)),
    render: () => { calls.renders += 1; },
    toast: message => calls.toasts.push(message),
    confirm: message => { calls.confirmations.push(message); return options.confirm !== false; },
    now: () => "2026-12-12T12:34:56.000Z",
    createBlob: (parts, blobOptions) => { const blob = { parts: Array.from(parts), options: blobOptions }; calls.blobs.push(blob); return blob; },
    createObjectURL: blob => { calls.objectUrlBlob = blob; return "blob:backup-1"; },
    createAnchor: () => { calls.anchors.push(anchor); return anchor; },
    appendAnchor: link => calls.appended.push(link),
    schedule: (callback, delay) => calls.scheduled.push({ callback, delay }),
    revokeObjectURL: url => calls.revoked.push(url)
  };
  const context = {};
  vm.runInNewContext(runtime, context, { filename: "backup-controller.js" });
  return { controller: context.WalletBackupController.create(dependencies), calls, anchor, getStored: () => stored.slice() };
}
test("exports a versioned JSON backup and completes the browser download lifecycle", () => {
  const transactions = [record("a", "2026-12-01"), record("b", "2026-12-02")];
  const h = createHarness({ currentTransactions: transactions });
  h.controller.exportBackup();
  const blob = h.calls.blobs[0];
  assert.equal(blob.options.type, "application/json");
  const backup = JSON.parse(blob.parts[0]);
  assert.deepEqual({ app: backup.app, version: backup.version, exportedAt: backup.exportedAt }, { app: "Wallet Money Tracker", version: 1, exportedAt: "2026-12-12T12:34:56.000Z" });
  assert.deepEqual(Array.from(backup.transactions, item => item.id), ["a", "b"]);
  assert.equal(h.anchor.href, "blob:backup-1");
  assert.equal(h.anchor.download, "wallet-money-tracker-backup.json");
  assert.equal(h.anchor.clicked, true);
  assert.equal(h.anchor.removed, true);
  assert.equal(h.calls.appended.length, 1);
  assert.equal(h.calls.scheduled[0].delay, 1000);
  h.calls.scheduled[0].callback();
  assert.deepEqual(h.calls.revoked, ["blob:backup-1"]);
  assert.deepEqual(h.calls.toasts, ["Backup exported"]);
  assert.deepEqual(transactions.map(item => item.id), ["a", "b"]);
});
test("restores only planned records, commits atomically, refreshes state, and renders", async () => {
  const existing = [record("existing", "2026-12-02")];
  const incoming = [record("new", "2026-12-01")];
  const h = createHarness({ existing });
  await h.controller.restoreBackupFile({ text: async () => JSON.stringify({ transactions: incoming }) });
  assert.equal(h.calls.validations, 1);
  assert.equal(h.calls.metaKey, "legacyImportComplete");
  assert.equal(h.calls.commits.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.commits[0])), { items: incoming, importComplete: false, hasHistoricalData: false, restoredCount: 2 });
  assert.deepEqual(h.calls.legacyFlags, [true]);
  assert.deepEqual(h.calls.transactionSets[0].map(item => item.id), ["new", "existing"]);
  assert.equal(h.calls.renders, 1);
  assert.deepEqual(h.calls.toasts, ["1 transaction(s) restored"]);
  assert.ok(h.calls.confirmations[0].includes("1 will be added; 0 matching records will be skipped"));
});
test("cancelled restore performs no commit or state refresh", async () => {
  const h = createHarness({ existing: [record("old", "2026-12-01")], confirm: false });
  await h.controller.restoreBackupFile({ text: async () => JSON.stringify({ transactions: [record("new", "2026-12-02")] }) });
  assert.equal(h.calls.commits.length, 0);
  assert.equal(h.calls.legacyFlags.length, 0);
  assert.equal(h.calls.transactionSets.length, 0);
  assert.equal(h.calls.renders, 0);
  assert.equal(h.calls.toasts.length, 0);
});
test("empty restore still follows the existing confirmation and commit contract", async () => {
  const existing = [record("same", "2026-12-01")];
  const h = createHarness({ existing });
  await h.controller.restoreBackupFile({ text: async () => JSON.stringify({ transactions: [record("same", "2026-12-01")] }) });
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls.commits[0])), { items: [], importComplete: false, hasHistoricalData: false, restoredCount: 1 });
  assert.deepEqual(h.calls.toasts, ["0 transaction(s) restored"]);
  assert.equal(h.calls.renders, 1);
});
test("historical transaction metadata is preserved during restore", async () => {
  const existing = [record("legacy", "2020-01-01", true)];
  const h = createHarness({ existing });
  await h.controller.restoreBackupFile({ text: async () => JSON.stringify({ transactions: [record("new", "2026-12-02")] }) });
  assert.equal(h.calls.commits[0].hasHistoricalData, true);
  assert.deepEqual(h.calls.legacyFlags, [false]);
});
test("backup validation errors propagate without committing or refreshing", async () => {
  const h = createHarness({ existing: [record("old", "2026-12-01")], validationError: new Error("duplicate transaction ids") });
  await assert.rejects(h.controller.restoreBackupFile({ text: async () => JSON.stringify({ transactions: [] }) }), /duplicate transaction ids/);
  assert.equal(h.calls.commits.length, 0);
  assert.equal(h.calls.transactionSets.length, 0);
  assert.equal(h.calls.renders, 0);
});
test("invalid JSON propagates before backup validation", async () => {
  const h = createHarness();
  await assert.rejects(h.controller.restoreBackupFile({ text: async () => "{" }), error => error.name === "SyntaxError" && /JSON/.test(error.message));
  assert.equal(h.calls.validations, 0);
  assert.equal(h.calls.commits.length, 0);
});
test("storage commit failure leaves in-memory state and UI untouched", async () => {
  const h = createHarness({ existing: [record("old", "2026-12-01")], commitError: new Error("storage unavailable") });
  await assert.rejects(h.controller.restoreBackupFile({ text: async () => JSON.stringify({ transactions: [record("new", "2026-12-02")] }) }), /storage unavailable/);
  assert.equal(h.calls.legacyFlags.length, 0);
  assert.equal(h.calls.transactionSets.length, 0);
  assert.equal(h.calls.renders, 0);
  assert.equal(h.calls.toasts.length, 0);
  assert.deepEqual(h.getStored().map(item => item.id), ["old"]);
});
test("a completed historical import flag is retained after restore", async () => {
  const h = createHarness({ existing: [record("old", "2026-12-01")], importComplete: true });
  await h.controller.restoreBackupFile({ text: async () => JSON.stringify({ transactions: [record("new", "2026-12-02")] }) });
  assert.equal(h.calls.commits[0].importComplete, true);
  assert.deepEqual(h.calls.legacyFlags, [false]);
});
