const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const runtime = fs.readFileSync(path.join(__dirname, "../js/reconciliation-controller.js"), "utf8");
const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];

function createHarness(accounts = {}) {
  const inputs = denominations.map(() => ({ value: "0", focused: false, focus() { this.focused = true; } }));
  const normalizedAccounts = Object.fromEntries(Object.entries(accounts).map(([key, value]) => [key, { digital: 0, type: "physical", ...value }]));
  const elements = {
    reconcileAccount: { value: "", innerHTML: "" },
    reconcileDenominations: {
      innerHTML: "",
      querySelectorAll: () => inputs,
      querySelector: () => inputs[0]
    },
    reconcileResult: { textContent: "", innerHTML: "" },
    reconcileDigitalCount: { value: "", focused: false, focus() { this.focused = true; } },
    reconcileCashSection: { hidden: false },
    reconcileDigitalSection: { hidden: false },
    reconcileDialog: { opened: false, showModal() { this.opened = true; } }
  };
  const calls = { calculations: [], toasts: [], controls: [] };
  const context = {
    Error,
    document: { getElementById: id => elements[id] ?? null },
    WalletDomain: {
      calculateCashReconciliation(expected, counted, values) {
        calls.calculations.push({ expected, counted, denominations: values });
        if (counted.some(value => Number(value) < 0)) throw new Error("Counted cash must use non-negative whole numbers.");
        return { expectedTotal: 1000, countedTotal: 1000, variance: 0, denominationDetails: [] };
      }
    },
    WalletView: {
      renderDigitalReconciliationResult(expected, counted) { calls.digital = { expected, counted }; return "digital:" + (counted - expected); },
      renderReconciliationControls(accounts, values) {
        calls.controls.push({ accounts, denominations: values });
        return { accountsHTML: accounts.map(item => "<option value=\"" + item.account + "\">" + item.displayName + "</option>").join(""), denominationsHTML: "<input>" };
      },
      renderReconciliationResult(comparison) {
        return "rendered:" + comparison.variance;
      }
    }
  };
  vm.runInNewContext(runtime, context);
  return {
    controller: context.WalletReconciliationController,
    elements,
    inputs,
    calls,
    dependencies: {
      denominations,
      getAccountComposition: () => normalizedAccounts,
      escapeHTML: value => String(value),
      formatMoney: value => "₱" + value.toFixed(2),
      toast: message => calls.toasts.push(message)
    }
  };
}

test("open renders sorted accounts, preselects the requested partition, opens the dialog and focuses the first count", () => {
  const harness = createHarness({ savings: { displayName: "Savings", counts: Array(9).fill(0) }, wallet: { displayName: "Wallet", counts: Array(9).fill(0) } });
  harness.controller.open("wallet", harness.dependencies);
  assert.deepEqual(JSON.parse(JSON.stringify(harness.calls.controls[0].accounts)), [{ account: "savings", displayName: "Savings" }, { account: "wallet", displayName: "Wallet" }]);
  assert.equal(harness.elements.reconcileAccount.value, "wallet");
  assert.equal(harness.elements.reconcileDialog.opened, true);
  assert.equal(harness.inputs[0].focused, true);
  assert.equal(harness.elements.reconcileResult.textContent, "Enter the counted balance to compare.");
});

test("open reports the empty-account state without opening a dialog", () => {
  const harness = createHarness();
  harness.controller.open("", harness.dependencies);
  assert.deepEqual(harness.calls.toasts, ["Create a partition before reconciling balances"]);
  assert.equal(harness.elements.reconcileDialog.opened, false);
});

test("refresh shows guidance for an unselected partition and incomplete counts", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", counts: Array(9).fill(0) } });
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.elements.reconcileResult.textContent, "Choose a partition.");
  harness.elements.reconcileAccount.value = "wallet";
  harness.inputs[0].value = "";
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.elements.reconcileResult.textContent, "Enter all nine denomination counts to compare.");
  assert.equal(harness.calls.calculations.length, 0);
});

test("refresh delegates the nine-count comparison and renders its result", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", counts: [1, 0, 0, 0, 0, 0, 0, 0, 0] } });
  harness.elements.reconcileAccount.value = "wallet";
  harness.inputs[0].value = "1";
  harness.controller.refresh(harness.dependencies);
  assert.deepEqual(Array.from(harness.calls.calculations[0].expected), [1, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(harness.calls.calculations[0].counted.length, 9);
  assert.equal(harness.elements.reconcileResult.innerHTML, "rendered:0");
});

test("refresh exposes domain validation errors without injecting HTML", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", counts: Array(9).fill(0) } });
  harness.elements.reconcileAccount.value = "wallet";
  harness.inputs[0].value = "-1";
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.elements.reconcileResult.textContent, "Counted cash must use non-negative whole numbers.");
  assert.equal(harness.elements.reconcileResult.innerHTML, "");
});


test("digital-only reconciliation compares exact whole cents without cash inputs", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "digital", digital: 123.45, counts: Array(9).fill(0) } });
  harness.controller.open("wallet", harness.dependencies);
  assert.equal(harness.elements.reconcileCashSection.hidden, true);
  assert.equal(harness.elements.reconcileDigitalSection.hidden, false);
  assert.equal(harness.elements.reconcileDigitalCount.focused, true);
  harness.elements.reconcileDigitalCount.value = "123.45";
  harness.controller.refresh(harness.dependencies);
  assert.deepEqual(harness.calls.digital, { expected: 12345, counted: 12345 });
  assert.equal(harness.elements.reconcileResult.innerHTML, "digital:0");
});

test("digital reconciliation rejects fractional cents and never rounds them silently", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "digital", digital: 1, counts: Array(9).fill(0) } });
  harness.elements.reconcileAccount.value = "wallet";
  harness.elements.reconcileDigitalCount.value = "1.001";
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.elements.reconcileResult.textContent, "Enter a valid digital amount using whole cents.");
  assert.equal(harness.calls.digital, undefined);
});

test("mixed reconciliation requires and reports both cash denominations and digital cents", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "mixed", digital: 10.25, counts: [1, 0, 0, 0, 0, 0, 0, 0, 0] } });
  harness.elements.reconcileAccount.value = "wallet";
  harness.inputs[0].value = "1";
  harness.elements.reconcileDigitalCount.value = "10.25";
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.calls.calculations.length, 1);
  assert.deepEqual(harness.calls.digital, { expected: 1025, counted: 1025 });
  assert.equal(harness.elements.reconcileResult.innerHTML, "rendered:0digital:0");
});
