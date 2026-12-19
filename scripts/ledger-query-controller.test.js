"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const configPath = path.join(root, "tsconfig.ledger-query-controller.json");
const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
assert.equal(configFile.error, undefined);
const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
const program = ts.createProgram(parsed.fileNames, parsed.options);
const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
assert.deepEqual(diagnostics, [], ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: ts.sys.getCurrentDirectory,
  getCanonicalFileName: fileName => fileName,
  getNewLine: () => ts.sys.newLine
}));
let emitted = "";
const result = program.emit(undefined, (fileName, data) => {
  if (fileName.endsWith("ledger-query-controller.js")) emitted = data;
});
assert.equal(result.emitSkipped, false);
assert.equal(result.diagnostics.length, 0);
assert.equal(
  emitted,
  fs.readFileSync(path.join(root, "js/ledger-query-controller.js"), "utf8"),
  "generated JavaScript must match the TypeScript compiler output byte-for-byte"
);

require("../js/ledger-query-controller.js");
const controller = globalThis.WalletLedgerQueryController;

function makeRequest(overrides = {}) {
  return {
    query: "",
    startLabel: "",
    endLabel: "",
    account: undefined,
    limit: 50,
    revision: 1,
    ...overrides
  };
}

function makeDependencies(overrides = {}) {
  const calls = [];
  const records = [{ id: "newest" }, { id: "older" }];
  const dependencies = {
    toDateKey: value => value,
    searchTransactions: async (...args) => {
      calls.push(["search", ...args]);
      return { records, total: 9 };
    },
    getTransactionsByDateRange: async (...args) => {
      calls.push(["range", ...args]);
      return { records, total: 7 };
    },
    getRecentTransactionsByAccount: async (...args) => {
      calls.push(["recent-account", ...args]);
      return records;
    },
    getRecentTransactions: async (...args) => {
      calls.push(["recent-all", ...args]);
      return records;
    },
    getAccountTransactionCount: account => {
      calls.push(["account-count", account]);
      return 5;
    },
    getTotalTransactionCount: () => {
      calls.push(["total-count"]);
      return 12;
    },
    ...overrides
  };
  return { dependencies, calls, records };
}

test("combined date and text search preserves query, account, bounds, and limit", async () => {
  const { dependencies, calls, records } = makeDependencies();
  const result = await controller.queryLedger(makeRequest({
    query: "coffee",
    startLabel: "2026-12-01",
    endLabel: "2026-12-31",
    account: "wallet",
    limit: 25,
    revision: 8
  }), dependencies);

  assert.deepEqual(calls, [["search", "coffee", 25, "wallet", "2026-12-01", "2026-12-31"]]);
  assert.deepEqual(result, { kind: "results", records, total: 9, revision: 8 });
});

test("date-only query supports open-ended start or end bounds", async () => {
  const { dependencies, calls, records } = makeDependencies();
  const result = await controller.queryLedger(makeRequest({
    endLabel: "2026-12-31",
    limit: 20
  }), dependencies);

  assert.deepEqual(calls, [["range", "", "2026-12-31", undefined, 20]]);
  assert.deepEqual(result, { kind: "results", records, total: 7, revision: 1 });
});

test("text-only search uses the recent/account index path without date bounds", async () => {
  const { dependencies, calls, records } = makeDependencies();
  const result = await controller.queryLedger(makeRequest({
    query: "rent",
    account: "cash",
    limit: 10
  }), dependencies);

  assert.deepEqual(calls, [["search", "rent", 10, "cash"]]);
  assert.deepEqual(result, { kind: "results", records, total: 9, revision: 1 });
});

test("account recent query uses account transaction count", async () => {
  const { dependencies, calls, records } = makeDependencies();
  const result = await controller.queryLedger(makeRequest({
    account: "cash",
    limit: 30
  }), dependencies);

  assert.deepEqual(calls, [["recent-account", "cash", 30], ["account-count", "cash"]]);
  assert.deepEqual(result, { kind: "results", records, total: 5, revision: 1 });
});

test("all-account recent query uses the authoritative total transaction count", async () => {
  const { dependencies, calls, records } = makeDependencies();
  const result = await controller.queryLedger(makeRequest({ limit: 40 }), dependencies);

  assert.deepEqual(calls, [["recent-all", 40], ["total-count"]]);
  assert.deepEqual(result, { kind: "results", records, total: 12, revision: 1 });
});

test("invalid date ranges return the existing message without querying storage", async () => {
  const { dependencies, calls } = makeDependencies();
  const result = await controller.queryLedger(makeRequest({
    startLabel: "2026-12-31",
    endLabel: "2026-12-01",
    revision: 4
  }), dependencies);

  assert.deepEqual(result, {
    kind: "invalid-range",
    message: "Start date must be on or before end date.",
    revision: 4
  });
  assert.deepEqual(calls, []);
});

test("empty result sets and storage order are preserved", async () => {
  const records = [];
  const { dependencies } = makeDependencies({
    searchTransactions: async () => ({ records, total: 0 })
  });
  const empty = await controller.queryLedger(makeRequest({ query: "missing" }), dependencies);
  assert.deepEqual(empty, { kind: "results", records: [], total: 0, revision: 1 });

  const ordered = [{ id: "newest" }, { id: "older" }];
  const withOrder = await controller.queryLedger(makeRequest({ query: "match" }), makeDependencies({
    searchTransactions: async () => ({ records: ordered, total: 2 })
  }).dependencies);
  assert.deepEqual(withOrder.records, ordered);
});

test("result revisions let the adapter reject stale asynchronous results", async () => {
  let resolveSearch;
  const { dependencies } = makeDependencies({
    searchTransactions: () => new Promise(resolve => { resolveSearch = resolve; })
  });
  const pending = controller.queryLedger(makeRequest({ query: "coffee", revision: 11 }), dependencies);
  resolveSearch({ records: [{ id: "late" }], total: 1 });
  const result = await pending;

  assert.equal(result.revision, 11);
  assert.equal(controller.isCurrentRevision(result, 11), true);
  assert.equal(controller.isCurrentRevision(result, 12), false);
});
