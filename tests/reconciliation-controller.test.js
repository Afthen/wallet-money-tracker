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
  const cashHeading = { hidden: false };
  const digitalHeading = { hidden: false };
  const formParts = {
    h2: { style: {} },
    ".form-note": { style: {} },
    "label.field-label": { style: {} },
    ".dialog-actions": { style: {} }
  };
  const elements = {
    reconcileAccount: { value: "", innerHTML: "" },
    reconcileForm: { style: {}, querySelector: selector => formParts[selector] ?? null },
    reconcileDenominations: {
      innerHTML: "",
      style: {},
      querySelectorAll: () => inputs,
      querySelector: () => inputs[0]
    },
    reconcileResult: { textContent: "", innerHTML: "", hidden: false, style: {} },
    reconcileDigitalCount: { value: "", focused: false, attributes: {}, focus() { this.focused = true; }, setAttribute(name, value) { this.attributes[name] = value; } },
    reconcileCashSection: { hidden: false, style: {}, querySelector: selector => selector === "h3" ? cashHeading : null },
    reconcileDigitalSection: { hidden: false, style: {}, querySelector: selector => selector === "h3" ? digitalHeading : null },
    reconcileDialog: { opened: false, closed: false, showModal() { this.opened = true; }, close() { this.closed = true; } }
  };
  const calls = { calculations: [], toasts: [], controls: [], applied: [], refreshed: 0 };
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
      toast: message => calls.toasts.push(message),
      applyReconciliation: async input => { calls.applied.push(input); return { status: "applied", transactionId: "reconciliation:" + input.operationId }; },
      refreshState: async () => { calls.refreshed += 1; }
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
  assert.equal(harness.elements.reconcileResult.textContent, "");
  assert.equal(harness.elements.reconcileResult.hidden, true);
  assert.equal(harness.elements.reconcileForm.style.display, "grid");
  assert.equal(harness.elements.reconcileForm.style.gridTemplateColumns, "repeat(3, minmax(0, 1fr))");
  assert.equal(harness.elements.reconcileDigitalSection.style.gridColumn, "1 / -1");
  assert.equal(harness.elements.reconcileCashSection.style.display, "contents");
  assert.equal(harness.elements.reconcileDenominations.style.display, "contents");
  assert.equal(harness.elements.reconcileCashSection.querySelector("h3").hidden, true);
  assert.equal(harness.elements.reconcileDigitalSection.querySelector("h3").hidden, true);
  assert.equal(harness.elements.reconcileDigitalCount.attributes["aria-label"], "Digital amount counted in PHP pesos");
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
  assert.equal(harness.elements.reconcileResult.hidden, false);
  harness.elements.reconcileAccount.value = "wallet";
  harness.inputs[0].value = "";
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.elements.reconcileResult.textContent, "Enter all nine denomination counts to compare.");
  assert.equal(harness.elements.reconcileResult.hidden, false);
  assert.equal(harness.calls.calculations.length, 0);
});

test("refresh delegates the nine-count comparison and renders its result", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", counts: [1, 0, 0, 0, 0, 0, 0, 0, 0] } });
  harness.elements.reconcileAccount.value = "wallet";
  harness.inputs[0].value = "1";
  harness.controller.refresh(harness.dependencies);
  assert.deepEqual(Array.from(harness.calls.calculations[0].expected), [1, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(harness.calls.calculations[0].counted.length, 9);
  assert.ok(harness.elements.reconcileResult.innerHTML.startsWith("rendered:0"));
  assert.equal(harness.elements.reconcileResult.hidden, false);
});

test("refresh exposes domain validation errors without injecting HTML", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", counts: Array(9).fill(0) } });
  harness.elements.reconcileAccount.value = "wallet";
  harness.inputs[0].value = "-1";
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.elements.reconcileResult.textContent, "Counted cash must use non-negative whole numbers.");
  assert.equal(harness.elements.reconcileResult.hidden, false);
  assert.equal(harness.elements.reconcileResult.innerHTML, "");
});


test("digital-only reconciliation compares exact whole cents without cash inputs", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "digital", digital: 123.45, counts: Array(9).fill(0) } });
  harness.controller.open("wallet", harness.dependencies);
  assert.equal(harness.elements.reconcileCashSection.hidden, true);
  assert.equal(harness.elements.reconcileCashSection.style.display, "none");
  assert.equal(harness.elements.reconcileDigitalSection.hidden, false);
  assert.equal(harness.elements.reconcileDigitalCount.focused, true);
  harness.elements.reconcileDigitalCount.value = "123.45";
  harness.controller.refresh(harness.dependencies);
  assert.deepEqual(harness.calls.digital, { expected: 12345, counted: 12345 });
  assert.ok(harness.elements.reconcileResult.innerHTML.startsWith("digital:0"));
  assert.equal(harness.elements.reconcileResult.hidden, false);
});

test("digital reconciliation rejects fractional cents and never rounds them silently", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "digital", digital: 1, counts: Array(9).fill(0) } });
  harness.elements.reconcileAccount.value = "wallet";
  harness.elements.reconcileDigitalCount.value = "1.001";
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.elements.reconcileResult.textContent, "Enter a valid digital amount using whole cents.");
  assert.equal(harness.calls.digital, undefined);
});

test("digital reconciliation rejects sub-cent values smaller than the former floating tolerance", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "digital", digital: 1, counts: Array(9).fill(0) } });
  harness.elements.reconcileAccount.value = "wallet";
  harness.elements.reconcileDigitalCount.value = "1.000000000001";
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.elements.reconcileResult.textContent, "Enter a valid digital amount using whole cents.");
  assert.equal(harness.calls.digital, undefined);
  assert.equal(harness.controller.parseDigitalCents("123.45"), 12345);
  assert.throws(() => harness.controller.parseDigitalCents("1.000000000001"), /whole cents/);
});

test("mixed reconciliation requires and reports both cash denominations and digital cents in the shared grid", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "mixed", digital: 10.25, counts: [1, 0, 0, 0, 0, 0, 0, 0, 0] } });
  harness.controller.open("wallet", harness.dependencies);
  assert.equal(harness.elements.reconcileCashSection.hidden, false);
  assert.equal(harness.elements.reconcileCashSection.style.display, "contents");
  assert.equal(harness.elements.reconcileDigitalSection.hidden, false);
  assert.equal(harness.elements.reconcileDigitalSection.style.gridColumn, "1 / -1");
  assert.equal(harness.elements.reconcileForm.style.display, "grid");
  harness.elements.reconcileAccount.value = "wallet";
  harness.inputs[0].value = "1";
  harness.elements.reconcileDigitalCount.value = "10.25";
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.calls.calculations.length, 1);
  assert.deepEqual(harness.calls.digital, { expected: 1025, counted: 1025 });
  assert.ok(harness.elements.reconcileResult.innerHTML.startsWith("rendered:0digital:0"));
  assert.equal(harness.elements.reconcileResult.hidden, false);
});

function actionEvent(action) {
  return { target: { closest: () => ({ dataset: { reconciliationAction: action }, disabled: false }) } };
}

test("reconciliation review and confirmation apply the exact counted digital cents and refresh state", async () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "digital", digital: 100, counts: Array(9).fill(0) } });
  harness.controller.open("wallet", harness.dependencies);
  harness.elements.reconcileDigitalCount.value = "123.45";
  harness.controller.refresh(harness.dependencies);
  await harness.controller.handleAction(actionEvent("review"), harness.dependencies);
  assert.match(harness.elements.reconcileResult.innerHTML, /Confirm reconciliation/);
  await harness.controller.handleAction(actionEvent("confirm"), harness.dependencies);
  assert.equal(harness.calls.applied.length, 1);
  assert.equal(harness.calls.applied[0].countedDigitalCents, 12345);
  assert.equal(harness.calls.applied[0].expected.digitalCents, 10000);
  assert.equal(harness.calls.refreshed, 1);
  assert.equal(harness.elements.reconcileDialog.closed, true);
  assert.deepEqual(harness.calls.toasts, ["Balances reconciled."]);
});

test("physical cash review commits denomination counts without inventing a digital balance", async () => {
  const counts = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "physical", digital: 0, counts } });
  harness.controller.open("wallet", harness.dependencies);
  harness.inputs[0].value = "2";
  harness.controller.refresh(harness.dependencies);
  await harness.controller.handleAction(actionEvent("review"), harness.dependencies);
  await harness.controller.handleAction(actionEvent("confirm"), harness.dependencies);
  assert.equal(harness.calls.applied.length, 1);
  assert.equal(harness.calls.applied[0].countedCounts[0], 2);
  assert.equal(harness.calls.applied[0].countedDigitalCents, 0);
  assert.equal(harness.calls.applied[0].expected.digitalCents, 0);
});

test("cancelling reconciliation review performs no ledger mutation", async () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "digital", digital: 100, counts: Array(9).fill(0) } });
  harness.controller.open("wallet", harness.dependencies);
  harness.elements.reconcileDigitalCount.value = "123.45";
  harness.controller.refresh(harness.dependencies);
  await harness.controller.handleAction(actionEvent("review"), harness.dependencies);
  await harness.controller.handleAction(actionEvent("cancel"), harness.dependencies);
  assert.equal(harness.calls.applied.length, 0);
  assert.equal(harness.calls.refreshed, 0);
  assert.equal(harness.elements.reconcileDialog.closed, false);
  assert.ok(harness.elements.reconcileResult.innerHTML.startsWith("digital:"));
});

test("confirmation retry reuses the same reconciliation operation ID after a transient failure", async () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", type: "digital", digital: 100, counts: Array(9).fill(0) } });
  harness.controller.open("wallet", harness.dependencies);
  harness.elements.reconcileDigitalCount.value = "123.45";
  harness.controller.refresh(harness.dependencies);
  await harness.controller.handleAction(actionEvent("review"), harness.dependencies);
  const original = harness.dependencies.applyReconciliation;
  let attempts = 0;
  harness.dependencies.applyReconciliation = async input => {
    attempts += 1;
    harness.calls.applied.push(input);
    if (attempts === 1) throw new Error("Temporary persistence failure.");
    return { status: "already_applied", transactionId: "reconciliation:" + input.operationId };
  };
  await harness.controller.handleAction(actionEvent("confirm"), harness.dependencies);
  await harness.controller.handleAction(actionEvent("confirm"), harness.dependencies);
  assert.equal(harness.calls.applied.length, 2);
  assert.equal(harness.calls.applied[0].operationId, harness.calls.applied[1].operationId);
  assert.deepEqual(harness.calls.toasts, ["This reconciliation was already applied."]);
  assert.equal(harness.calls.refreshed, 1);
});


function correctionInput(overrides = {}) {
  return {
    account: "wallet",
    displayName: "Wallet",
    expectedCounts: Array(9).fill(0),
    countedCounts: Array(9).fill(0),
    expectedDigitalCents: 0,
    countedDigitalCents: 0,
    denominations,
    ...overrides
  };
}

test("cash reconciliation creates one positive signed movement for the counted difference", () => {
  const harness = createHarness();
  const expectedCounts = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  const countedCounts = [2, 0, 0, 0, 0, 0, 0, 0, 0];
  const result = harness.controller.buildCorrectionMovement(correctionInput({ expectedCounts, countedCounts }));

  assert.equal(result.description, "Balance reconciliation: Wallet");
  assert.equal(result.beforeTotalCents, 100000);
  assert.equal(result.afterTotalCents, 200000);
  assert.equal(result.deltaTotalCents, 100000);
  assert.deepEqual(Array.from(result.movement.counts), [1, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(result.movement.digital, 0);
  assert.equal(result.movement.amount, 1000);
  assert.equal(result.movement.account, "wallet");
  assert.equal(result.movement.displayName, "Wallet");
});

test("cash reconciliation preserves negative correction signs", () => {
  const harness = createHarness();
  const result = harness.controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [2, 0, 0, 0, 0, 0, 0, 0, 0],
    countedCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0]
  }));

  assert.equal(result.deltaTotalCents, -100000);
  assert.deepEqual(Array.from(result.movement.counts), [-1, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(result.movement.amount, -1000);
});

test("digital reconciliation converts exact cents into the standard movement amount", () => {
  const harness = createHarness();
  const result = harness.controller.buildCorrectionMovement(correctionInput({
    expectedDigitalCents: 12345,
    countedDigitalCents: 23456
  }));

  assert.equal(result.beforeTotalCents, 12345);
  assert.equal(result.afterTotalCents, 23456);
  assert.equal(result.deltaTotalCents, 11111);
  assert.equal(result.movement.digital, 111.11);
  assert.equal(result.movement.amount, 111.11);
  assert.deepEqual(Array.from(result.movement.counts), Array(9).fill(0));
});

test("mixed reconciliation groups cash and digital corrections in one movement", () => {
  const harness = createHarness();
  const result = harness.controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0],
    countedCounts: Array(9).fill(0),
    expectedDigitalCents: 10000,
    countedDigitalCents: 25000
  }));

  assert.equal(result.beforeTotalCents, 110000);
  assert.equal(result.afterTotalCents, 25000);
  assert.equal(result.deltaTotalCents, -85000);
  assert.deepEqual(Array.from(result.movement.counts), [-1, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(result.movement.digital, 150);
  assert.equal(result.movement.amount, -850);
});

test("an unchanged balance returns no movement and a zero correction", () => {
  const harness = createHarness();
  const counts = [1, 2, 0, 0, 0, 0, 0, 0, 0];
  const result = harness.controller.buildCorrectionMovement(correctionInput({
    expectedCounts: counts,
    countedCounts: counts.slice(),
    expectedDigitalCents: 12345,
    countedDigitalCents: 12345
  }));

  assert.equal(result.movement, null);
  assert.equal(result.deltaTotalCents, 0);
  assert.equal(result.beforeTotalCents, result.afterTotalCents);
});

test("equal-value denomination changes remain auditable even when the net amount is zero", () => {
  const harness = createHarness();
  const result = harness.controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0],
    countedCounts: [0, 0, 0, 10, 0, 0, 0, 0, 0]
  }));

  assert.notEqual(result.movement, null);
  assert.equal(result.deltaTotalCents, 0);
  assert.equal(result.movement.amount, 0);
  assert.deepEqual(Array.from(result.movement.counts), [-1, 0, 0, 10, 0, 0, 0, 0, 0]);
});

test("reconciliation corrections reject invalid counts, cents, and incomplete denomination sets", () => {
  const harness = createHarness();
  assert.throws(() => harness.controller.buildCorrectionMovement(correctionInput({
    countedCounts: [-1, 0, 0, 0, 0, 0, 0, 0, 0]
  })), /non-negative whole numbers/);
  assert.throws(() => harness.controller.buildCorrectionMovement(correctionInput({
    countedCounts: [0.5, 0, 0, 0, 0, 0, 0, 0, 0]
  })), /non-negative whole numbers/);
  assert.throws(() => harness.controller.buildCorrectionMovement(correctionInput({
    countedDigitalCents: -1
  })), /whole cents/);
  assert.throws(() => harness.controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [0],
    countedCounts: [0]
  })), /all nine denomination counts/);
  assert.throws(() => harness.controller.buildCorrectionMovement(correctionInput({
    account: " "
  })), /partition identity/);
});

test("reconciliation corrections reject unsafe totals before producing a movement", () => {
  const harness = createHarness();
  assert.throws(() => harness.controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [Number.MAX_SAFE_INTEGER, 0, 0, 0, 0, 0, 0, 0, 0]
  })), /safe integer range/);
});

test("reconciliation correction construction does not mutate the recorded or counted snapshots", () => {
  const harness = createHarness();
  const expectedCounts = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  const countedCounts = [2, 0, 0, 0, 0, 0, 0, 0, 0];
  const expectedSnapshot = expectedCounts.slice();
  const countedSnapshot = countedCounts.slice();

  harness.controller.buildCorrectionMovement(correctionInput({ expectedCounts, countedCounts }));

  assert.deepEqual(expectedCounts, expectedSnapshot);
  assert.deepEqual(countedCounts, countedSnapshot);
});
