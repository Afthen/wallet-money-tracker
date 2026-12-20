"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const runtime = fs.readFileSync(path.join(__dirname, "../js/reconciliation-controller.js"), "utf8");
const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];

function createHarness(accounts = {}) {
  const inputs = denominations.map(() => ({ value: "", focused: false, focus() { this.focused = true; } }));
  const normalizedAccounts = Object.fromEntries(Object.entries(accounts).map(([key, value]) => [key, {
    digital: 0,
    type: "physical",
    isRetired: false,
    ...value
  }]));
  const addedAccounts = new Set();
  const elements = {
    reconcileAccount: { value: "", innerHTML: "" },
    reconciliationPanel: { hidden: true },
    reconcileDenominations: {
      innerHTML: "",
      querySelectorAll: () => inputs,
      querySelector: () => inputs[0]
    },
    reconcileResult: {
      textContent: "",
      innerHTML: "",
      hidden: false,
      insertAdjacentHTML(_position, html) { this.innerHTML += html; }
    },
    reconcileDigitalCount: { value: "", focused: false, focus() { this.focused = true; } },
    reconcileCashSection: { hidden: false },
    reconcileDigitalSection: { hidden: false }
  };
  const calls = { toasts: [], controls: [], added: [] };
  const context = {
    Error,
    Number,
    BigInt,
    document: { getElementById: id => elements[id] ?? null },
    WalletView: {
      sortPartitionEntries(entries) {
        return [...entries].sort(([leftKey, a], [rightKey, b]) => {
          const frequency = Number(b.transactionCount || 0) - Number(a.transactionCount || 0);
          if (frequency) return frequency;
          const updated = String(b.lastActivityAt || "").localeCompare(String(a.lastActivityAt || ""));
          if (updated) return updated;
          const amount = Number(b.total || 0) - Number(a.total || 0);
          if (amount) return amount;
          return a.displayName.localeCompare(b.displayName) || leftKey.localeCompare(rightKey);
        });
      },
      renderReconciliationControls(accountsList, values) {
        calls.controls.push({ accounts: accountsList, denominations: values });
        return {
          accountsHTML: accountsList.map(item => "<option value=\"" + item.account + "\">" + item.displayName + "</option>").join(""),
          denominationsHTML: values.map(value => '<input data-count-denom="' + value + '">').join("")
        };
      }
    }
  };
  vm.runInNewContext(runtime, context);
  return {
    controller: context.WalletReconciliationController,
    elements,
    inputs,
    calls,
    addedAccounts,
    dependencies: {
      denominations,
      getAccountComposition: () => normalizedAccounts,
      escapeHTML: value => String(value),
      formatMoney: value => "₱" + Number(value).toFixed(2),
      toast: message => calls.toasts.push(message),
      hasCorrection: account => addedAccounts.has(account),
      addCorrection: (movement, account, description) => {
        calls.added.push({ movement, account, description });
        if (movement) addedAccounts.add(account);
        else addedAccounts.delete(account);
      }
    }
  };
}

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

function actionEvent(action) {
  return { target: { closest: () => ({ dataset: { reconciliationAction: action } }) } };
}

test("open renders sorted accounts, preselects the requested partition, opens the inline panel and focuses its count", () => {
  const harness = createHarness({
    savings: { displayName: "Savings", counts: Array(9).fill(0), total: 1000, transactionCount: 1, lastActivityAt: "2026-12-20" },
    wallet: { displayName: "Wallet", counts: Array(9).fill(0), total: 10, transactionCount: 2, lastActivityAt: "2026-01-01" }
  });
  harness.controller.open("wallet", harness.dependencies);

  assert.deepEqual(JSON.parse(JSON.stringify(harness.calls.controls[0].accounts)), [
    { account: "wallet", displayName: "Wallet" },
    { account: "savings", displayName: "Savings" }
  ]);
  assert.equal(harness.elements.reconcileAccount.value, "wallet");
  assert.equal(harness.elements.reconciliationPanel.hidden, false);
  assert.equal(harness.inputs[0].focused, true);
  assert.equal(harness.elements.reconcileResult.hidden, false);
  assert.match(harness.elements.reconcileResult.textContent, /Enter all nine denomination counts/);
});

test("open excludes retired partitions and reports an empty selection without opening a panel", () => {
  const harness = createHarness({
    archived: { displayName: "Archived", counts: Array(9).fill(0), isRetired: true }
  });
  harness.controller.open("", harness.dependencies);
  assert.deepEqual(harness.calls.toasts, ["Create a partition before reconciling balances"]);
  assert.equal(harness.elements.reconciliationPanel.hidden, true);
});

test("refresh guides incomplete counts and does not create a correction", () => {
  const harness = createHarness({ wallet: { displayName: "Wallet", counts: Array(9).fill(0) } });
  harness.controller.open("wallet", harness.dependencies);
  assert.match(harness.elements.reconcileResult.textContent, /Enter all nine denomination counts/);
  assert.equal(harness.calls.added.length, 0);
});

test("physical count previews a signed correction movement without persisting it", () => {
  const harness = createHarness({
    wallet: { displayName: "Wallet", counts: [1, 0, 0, 0, 0, 0, 0, 0, 0] }
  });
  harness.controller.open("wallet", harness.dependencies);
  harness.inputs.forEach(input => { input.value = "0"; });
  harness.inputs[0].value = "2";
  harness.controller.refresh(harness.dependencies);

  assert.match(harness.elements.reconcileResult.innerHTML, /Recorded/);
  assert.match(harness.elements.reconcileResult.innerHTML, /Counted/);
  assert.match(harness.elements.reconcileResult.innerHTML, /Adjustment \+₱1000\.00/);
  assert.match(harness.elements.reconcileResult.innerHTML, /data-reconciliation-action="add"/);
  assert.equal(harness.calls.added.length, 0);
});

test("digital-only reconciliation compares exact cents and hides physical count fields", () => {
  const harness = createHarness({
    wallet: { displayName: "Wallet", type: "digital", digital: 123.45, counts: Array(9).fill(0) }
  });
  harness.controller.open("wallet", harness.dependencies);
  assert.equal(harness.elements.reconcileCashSection.hidden, true);
  assert.equal(harness.elements.reconcileDigitalSection.hidden, false);
  assert.equal(harness.elements.reconcileDigitalCount.focused, true);
  harness.elements.reconcileDigitalCount.value = "234.56";
  harness.controller.refresh(harness.dependencies);
  assert.match(harness.elements.reconcileResult.innerHTML, /Adjustment \+₱111\.11/);
  assert.match(harness.elements.reconcileResult.innerHTML, /data-reconciliation-action="add"/);
});

test("digital reconciliation rejects fractional cents instead of silently rounding", () => {
  const harness = createHarness({
    wallet: { displayName: "Wallet", type: "digital", digital: 1, counts: Array(9).fill(0) }
  });
  harness.controller.open("wallet", harness.dependencies);
  harness.elements.reconcileDigitalCount.value = "1.001";
  harness.controller.refresh(harness.dependencies);
  assert.equal(harness.elements.reconcileResult.textContent, "Enter a valid digital amount using whole cents.");
  assert.equal(harness.controller.parseDigitalCents("123.45"), 12345);
  assert.throws(() => harness.controller.parseDigitalCents("1.000000000001"), /whole cents/);
});

test("mixed reconciliation groups cash and digital differences in one movement", () => {
  const harness = createHarness({
    wallet: { displayName: "Wallet", type: "mixed", digital: 10.25, counts: [1, 0, 0, 0, 0, 0, 0, 0, 0] }
  });
  harness.controller.open("wallet", harness.dependencies);
  harness.inputs.forEach(input => { input.value = "0"; });
  harness.inputs[0].value = "0";
  harness.elements.reconcileDigitalCount.value = "1160.25";
  harness.controller.refresh(harness.dependencies);
  assert.match(harness.elements.reconcileResult.innerHTML, /Adjustment \+₱150\.00/);
});

test("adding, updating, and removing a correction changes only the transaction draft", () => {
  const harness = createHarness({
    wallet: { displayName: "Wallet", type: "digital", digital: 100, counts: Array(9).fill(0) }
  });
  harness.controller.open("wallet", harness.dependencies);
  harness.elements.reconcileDigitalCount.value = "123.45";
  harness.controller.refresh(harness.dependencies);
  harness.controller.handleAction(actionEvent("add"), harness.dependencies);
  assert.equal(harness.calls.added.length, 1);
  assert.equal(harness.calls.added[0].movement.digital, 23.45);
  assert.equal(harness.calls.added[0].description, "Balance reconciliation");
  assert.match(harness.elements.reconcileResult.innerHTML, /Update correction/);

  harness.elements.reconcileDigitalCount.value = "130.00";
  harness.controller.refresh(harness.dependencies);
  harness.controller.handleAction(actionEvent("update"), harness.dependencies);
  assert.equal(harness.calls.added.length, 2);
  assert.equal(harness.calls.added[1].movement.digital, 30);

  harness.elements.reconcileDigitalCount.value = "100.00";
  harness.controller.refresh(harness.dependencies);
  assert.match(harness.elements.reconcileResult.innerHTML, /Remove correction/);
  harness.controller.handleAction(actionEvent("remove"), harness.dependencies);
  assert.equal(harness.calls.added.length, 3);
  assert.equal(harness.calls.added[2].movement, null);
  assert.equal(harness.addedAccounts.has("wallet"), false);
  assert.equal(harness.calls.toasts.length, 3);
});

test("zero difference creates no movement unless a prior draft correction needs removal", () => {
  const harness = createHarness({
    wallet: { displayName: "Wallet", type: "digital", digital: 100, counts: Array(9).fill(0) }
  });
  harness.controller.open("wallet", harness.dependencies);
  harness.elements.reconcileDigitalCount.value = "100.00";
  harness.controller.refresh(harness.dependencies);
  assert.match(harness.elements.reconcileResult.innerHTML, /No adjustment needed/);
  assert.doesNotMatch(harness.elements.reconcileResult.innerHTML, /data-reconciliation-action/);
});

test("cash denomination changes remain auditable even when the net amount is zero", () => {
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

test("correction construction rejects invalid values and unsafe totals", () => {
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
    expectedCounts: [Number.MAX_SAFE_INTEGER, 0, 0, 0, 0, 0, 0, 0, 0]
  })), /safe integer range/);
});

test("correction construction does not mutate the counted or recorded snapshots", () => {
  const harness = createHarness();
  const expectedCounts = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  const countedCounts = [2, 0, 0, 0, 0, 0, 0, 0, 0];
  const expectedSnapshot = expectedCounts.slice();
  const countedSnapshot = countedCounts.slice();
  harness.controller.buildCorrectionMovement(correctionInput({ expectedCounts, countedCounts }));
  assert.deepEqual(expectedCounts, expectedSnapshot);
  assert.deepEqual(countedCounts, countedSnapshot);
});
