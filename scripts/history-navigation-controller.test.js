"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
const configPath = path.join(root, "tsconfig.history-navigation-controller.json");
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
  if (fileName.endsWith("history-navigation-controller.js")) emitted = data;
});
assert.equal(result.emitSkipped, false);
assert.equal(result.diagnostics.length, 0);
assert.equal(
  emitted,
  fs.readFileSync(path.join(root, "js/history-navigation-controller.js"), "utf8"),
  "generated JavaScript must match the TypeScript compiler output byte-for-byte"
);

require("../js/history-navigation-controller.js");
const controller = globalThis.WalletHistoryNavigationController;

test("week range starts Monday and ends Sunday", () => {
  assert.deepEqual(controller.rangeForPeriod("week", new Date(2026, 11, 16, 9)), {
    start: "2026-12-14", end: "2026-12-20", month: "", activePeriod: "week"
  });
});

test("day and month periods preserve local calendar dates", () => {
  assert.deepEqual(controller.rangeForPeriod("day", new Date(2026, 11, 16)), {
    start: "2026-12-16", end: "2026-12-16", month: "", activePeriod: "day"
  });
  assert.deepEqual(controller.rangeForPeriod("month", new Date(2026, 11, 16)), {
    start: "2026-12-01", end: "2026-12-31", month: "2026-12", activePeriod: "month"
  });
});

test("month selection validates input and handles leap years", () => {
  assert.deepEqual(controller.rangeForMonth("2024-02"), {
    start: "2024-02-01", end: "2024-02-29", month: "2024-02", activePeriod: null
  });
  assert.equal(controller.rangeForMonth("2026-13"), null);
  assert.equal(controller.rangeForMonth("2026-00"), null);
  assert.equal(controller.rangeForMonth("2026-2"), null);
});

test("month shifting crosses year boundaries and rejects fractional offsets", () => {
  assert.equal(controller.shiftMonth("2026-12", 1), "2027-01");
  assert.equal(controller.shiftMonth("2027-01", -1), "2026-12");
  assert.equal(controller.shiftMonth("2026-12", 0.5), null);
  assert.equal(controller.shiftMonth("", 0, new Date(2026, 11, 16)), "2026-12");
});

test("custom ranges expose a month only when both endpoints share it", () => {
  assert.deepEqual(controller.navigationFromCustomRange("2026-12-01", "2026-12-31"), {
    month: "2026-12", activePeriod: null
  });
  assert.deepEqual(controller.navigationFromCustomRange("2026-12-31", "2027-01-01"), {
    month: "", activePeriod: null
  });
});
