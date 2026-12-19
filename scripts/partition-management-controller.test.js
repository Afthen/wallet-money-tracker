"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const configPath = path.join(__dirname, "tsconfig.partition-management-controller.json");
const config = ts.readConfigFile(configPath, ts.sys.readFile);
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, __dirname);
const program = ts.createProgram(parsed.fileNames, parsed.options);
const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)];
if (diagnostics.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
  getCurrentDirectory: ts.sys.getCurrentDirectory, getCanonicalFileName: x => x, getNewLine: () => ts.sys.newLine
}));
const emitted = program.emit();
if (emitted.emitSkipped || emitted.diagnostics.length) throw new Error("Partition controller emit failed.");
require("../js/partition-management-controller.js");
const controller = globalThis.WalletPartitionManagementController;
function fixture(overrides = {}) {
  const calls = [];
  const partition = { account: "cash-wallet", type: "physical", isHidden: false };
  const deps = {
    getPartitions: () => [partition],
    createPartition: async (...args) => calls.push(["create", ...args]),
    updatePartition: async (...args) => calls.push(["update", ...args]),
    refreshState: async () => calls.push(["refresh"]),
    toast: value => calls.push(["toast", value]),
    setError: value => calls.push(["error", value]),
    clearNewPartitionName: () => calls.push(["clear"]),
    focusNewPartitionName: () => calls.push(["focus"]),
    ...overrides
  };
  return { calls, partition, deps };
}
test("exports classic-script partition mutation functions", () => {
  assert.equal(typeof controller.createManagedPartition, "function");
  assert.equal(typeof controller.updateManagedPartitionType, "function");
  assert.equal(typeof controller.toggleManagedPartitionVisibility, "function");
});
test("creation clears and focuses only after storage succeeds", async () => {
  const { calls, deps } = fixture();
  await controller.createManagedPartition("Travel", "mixed", deps);
  assert.deepEqual(calls, [["error", ""], ["create", "Travel", "mixed"], ["clear"], ["refresh"], ["focus"], ["toast", "Partition created"]]);
});
test("duplicate creation retains the input and maps ConstraintError", async () => {
  const { calls, deps } = fixture({ createPartition: async () => { throw Object.assign(new Error("duplicate"), { name: "ConstraintError" }); } });
  await controller.createManagedPartition("Travel", "physical", deps);
  assert.deepEqual(calls, [["error", ""], ["error", "A partition with this name already exists."]]);
});
test("type-change failure restores the prior selection and preserves balance safety", async () => {
  const { calls, deps } = fixture({ updatePartition: async () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); } });
  const select = { value: "digital" };
  await controller.updateManagedPartitionType("cash-wallet", "digital", select, deps);
  assert.equal(select.value, "physical");
  assert.equal(calls.at(-1)[1], "This type would exclude a non-zero cash or digital balance. Adjust the balance before changing the type.");
});
test("visibility toggles identity and reports the resulting state", async () => {
  const { calls, partition, deps } = fixture();
  await controller.toggleManagedPartitionVisibility("cash-wallet", deps);
  assert.deepEqual(calls.slice(-3), [["update", "cash-wallet", { isHidden: true }], ["refresh"], ["toast", "Partition hidden"]]);
  partition.isHidden = true; calls.length = 0;
  await controller.toggleManagedPartitionVisibility("cash-wallet", deps);
  assert.deepEqual(calls.slice(-3), [["update", "cash-wallet", { isHidden: false }], ["refresh"], ["toast", "Partition shown"]]);
});
test("missing partitions are no-ops", async () => {
  const { calls, deps } = fixture({ getPartitions: () => [] });
  await controller.updateManagedPartitionType("missing", "digital", { value: "digital" }, deps);
  await controller.toggleManagedPartitionVisibility("missing", deps);
  assert.deepEqual(calls, []);
});
test("generated JavaScript matches strict TypeScript compiler output byte-for-byte", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-partition-"));
  const output = path.join(dir, "partition-management-controller.js");
  try {
    const p = ts.createProgram(parsed.fileNames, { ...parsed.options, outDir: dir });
    assert.deepEqual(ts.getPreEmitDiagnostics(p), []);
    const result = p.emit();
    assert.equal(result.emitSkipped, false);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(fs.readFileSync(output, "utf8"), fs.readFileSync(path.join(root, "js/partition-management-controller.js"), "utf8"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
