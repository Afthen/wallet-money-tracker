"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const runtime = fs.readFileSync(path.join(__dirname, "../js/legacy-import-controller.js"), "utf8");
const record = (id, date, imported = false) => ({ id, date, description: "Test " + id, entries: [], imported });
const normalize = value => JSON.parse(JSON.stringify(value));

function createHarness(options = {}) {
  let stored = (options.existing || []).slice();
  const calls = { metaKey: null, parsedText: null, commits: [], flags: [], transactionSets: [], renders: 0, toasts: [], alerts: [] };
  const listeners = {};
  const input = {
    files: [],
    value: "",
    clicks: 0,
    click() { this.clicks += 1; },
    addEventListener(type, callback) { listeners["input:" + type] = callback; }
  };
  const button = {
    clicks: 0,
    click() { this.clicks += 1; },
    addEventListener(type, callback) { listeners["button:" + type] = callback; }
  };
  const dependencies = {
    getMeta: async key => { calls.metaKey = key; return options.importComplete || false; },
    parseLegacyTSV: text => { calls.parsedText = text; if (options.parseError) throw options.parseError; return Array.from(options.parsed || []); },
    getAllTransactions: async () => stored.slice(),
    planBackupRestore: (existing, incoming) => {
      const toAdd = Array.from(incoming).filter(item => !existing.some(current => current.id === item.id));
      return { toAdd, skipped: incoming.length - toAdd.length };
    },
    commitLegacyImport: async (items, metadata) => {
      calls.commits.push({ items: Array.from(items), metadata });
      if (options.commitError) throw options.commitError;
      stored = stored.concat(Array.from(items));
    },
    setNeedsLegacyImport: value => calls.flags.push(value),
    setTransactions: items => calls.transactionSets.push(Array.from(items)),
    sortTransactions: items => Array.from(items).sort((a, b) => a.date.localeCompare(b.date)),
    render: () => { calls.renders += 1; },
    toast: message => calls.toasts.push(message),
    alert: message => calls.alerts.push(message),
    now: () => "2026-12-12T12:34:56.000Z"
  };
  const context = {};
  vm.runInNewContext(runtime, context, { filename: "legacy-import-controller.js" });
  return {
    controller: context.WalletLegacyImportController.create(dependencies),
    calls, input, button, listeners,
    getStored: () => stored.slice()
  };
}

test("refreshes first-run legacy import state from IndexedDB metadata", async () => {
  const fresh = createHarness();
  await fresh.controller.refreshNeedsLegacyImport();
  assert.equal(fresh.calls.metaKey, "legacyImportComplete");
  assert.deepEqual(fresh.calls.flags, [true]);
  const complete = createHarness({ importComplete: { importedAt: "2026-12-01" } });
  await complete.controller.refreshNeedsLegacyImport();
  assert.deepEqual(complete.calls.flags, [false]);
});

test("imports valid TSV records atomically and refreshes sorted UI state", async () => {
  const existing = [record("existing", "2026-12-02")];
  const incoming = [record("new", "2026-12-01"), record("existing", "2026-12-02")];
  const h = createHarness({ existing, parsed: incoming });
  await h.controller.importLegacyFile({ name: "wallet.tsv", text: async () => "synthetic TSV" });
  assert.equal(h.calls.parsedText, "synthetic TSV");
  assert.deepEqual(normalize(h.calls.commits[0]), {
    items: [incoming[0]],
    metadata: { importedAt: "2026-12-12T12:34:56.000Z", count: 2, source: "wallet.tsv" }
  });
  assert.deepEqual(h.calls.flags, [false]);
  assert.deepEqual(h.calls.transactionSets[0].map(item => item.id), ["new", "existing"]);
  assert.equal(h.calls.renders, 1);
  assert.deepEqual(h.calls.toasts, ["1 historical transactions imported; 1 matching records skipped"]);
  assert.equal(h.getStored().length, 2);
});

test("uses the local spreadsheet export fallback when a file has no name", async () => {
  const h = createHarness({ parsed: [record("new", "2026-12-01")] });
  await h.controller.importLegacyFile({ name: "", text: async () => "synthetic TSV" });
  assert.equal(h.calls.commits[0].metadata.source, "local spreadsheet export");
});

test("does nothing when no file is selected", async () => {
  const h = createHarness({ parsed: [record("new", "2026-12-01")] });
  await h.controller.importLegacyFile(null);
  assert.equal(h.calls.parsedText, null);
  assert.equal(h.calls.commits.length, 0);
  assert.equal(h.calls.renders, 0);
});

test("rejects an empty TSV before storage commit or UI refresh", async () => {
  const h = createHarness({ parsed: [] });
  await assert.rejects(h.controller.importLegacyFile({ name: "empty.tsv", text: async () => "header only" }), /No transaction rows/);
  assert.equal(h.calls.commits.length, 0);
  assert.equal(h.calls.flags.length, 0);
  assert.equal(h.calls.renders, 0);
});

test("propagates TSV parser errors without committing", async () => {
  const h = createHarness({ parseError: new Error("invalid historical row") });
  await assert.rejects(h.controller.importLegacyFile({ name: "bad.tsv", text: async () => "bad row" }), /invalid historical row/);
  assert.equal(h.calls.commits.length, 0);
  assert.equal(h.calls.renders, 0);
});

test("a failed atomic commit leaves stored records and UI state untouched", async () => {
  const old = record("old", "2026-12-02");
  const h = createHarness({ existing: [old], parsed: [record("new", "2026-12-01")], commitError: new Error("storage unavailable") });
  await assert.rejects(h.controller.importLegacyFile({ name: "wallet.tsv", text: async () => "synthetic TSV" }), /storage unavailable/);
  assert.deepEqual(h.getStored().map(item => item.id), ["old"]);
  assert.equal(h.calls.flags.length, 0);
  assert.equal(h.calls.transactionSets.length, 0);
  assert.equal(h.calls.renders, 0);
  assert.equal(h.calls.toasts.length, 0);
});

test("binds the import button and resets the file input after a successful selection", async () => {
  const h = createHarness({ parsed: [record("new", "2026-12-01")] });
  h.controller.bind(h.button, h.input);
  h.listeners["button:click"]();
  assert.equal(h.input.clicks, 1);
  h.input.files = [{ name: "wallet.tsv", text: async () => "synthetic TSV" }];
  h.input.value = "C:\\fakepath\\wallet.tsv";
  await h.listeners["input:change"]();
  assert.equal(h.input.value, "");
  assert.equal(h.calls.renders, 1);
  assert.equal(h.calls.alerts.length, 0);
});

test("alerts on import failure and still resets the file input", async () => {
  const h = createHarness({ parsed: [] });
  h.controller.bind(h.button, h.input);
  h.input.files = [{ name: "empty.tsv", text: async () => "header only" }];
  h.input.value = "C:\\fakepath\\empty.tsv";
  await h.listeners["input:change"]();
  assert.equal(h.input.value, "");
  assert.deepEqual(h.calls.alerts, ["Import failed: No transaction rows could be read from that file."]);
  assert.equal(h.calls.commits.length, 0);
});

test("duplicate-only imports preserve the matching record and report skipped count", async () => {
  const same = record("same", "2026-12-01");
  const h = createHarness({ existing: [same], parsed: [same] });
  await h.controller.importLegacyFile({ name: "wallet.tsv", text: async () => "synthetic TSV" });
  assert.deepEqual(normalize(h.calls.commits[0]), {
    items: [],
    metadata: { importedAt: "2026-12-12T12:34:56.000Z", count: 1, source: "wallet.tsv" }
  });
  assert.deepEqual(h.calls.toasts, ["0 historical transactions imported; 1 matching records skipped"]);
  assert.equal(h.getStored().length, 1);
});
