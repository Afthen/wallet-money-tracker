const test = require("node:test");
const assert = require("node:assert/strict");
require("../js/domain.js");
require("../js/movement-form.js");

const form = globalThis.WalletMovementForm;
const domain = globalThis.WalletDomain;
const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
const helpers = {
  denominations,
  numeric: domain.numeric,
  entryAmount: entry => domain.entryAmount(entry, denominations),
  formatMoney: value => "₱" + Number(value).toFixed(2)
};

function fakeCard({ mode = "digital", account = " Wallet ", digital = "0", counts = {} } = {}) {
  const controls = new Map([
    [".movement-mode", { value: mode }],
    [".digital-field", { hidden: false }],
    [".denom-details", { hidden: true, open: false }],
    [".digital-input", { value: digital }],
    [".account-input", { value: account }]
  ]);
  for (const denomination of denominations) {
    controls.set('[data-denom="' + denomination + '"]', { value: String(counts[denomination] ?? 0) });
  }
  return { querySelector: selector => controls.get(selector) || null, controls };
}

test("movement mode toggles digital and denomination controls exactly", () => {
  const { card, controls } = fakeCard();
  form.setMovementMode(card, "mixed");
  assert.equal(controls.get(".movement-mode").value, "mixed");
  assert.equal(controls.get(".digital-field").hidden, false);
  assert.equal(controls.get(".denom-details").hidden, false);
  assert.equal(controls.get(".denom-details").open, true);

  form.setMovementMode(card, "cash");
  assert.equal(controls.get(".digital-field").hidden, true);
  assert.equal(controls.get(".denom-details").hidden, false);
  assert.equal(controls.get(".denom-details").open, true);

  form.setMovementMode(card, "digital");
  assert.equal(controls.get(".digital-field").hidden, false);
  assert.equal(controls.get(".denom-details").hidden, true);
  assert.equal(controls.get(".denom-details").open, false);
});

test("digital mode zeroes every denomination and preserves decimal amount", () => {
  const { card } = fakeCard({ mode: "digital", digital: "12.50", counts: { 1000: 9 } });
  assert.deepEqual(form.readMovement(card, helpers), {
    account: "Wallet",
    counts: Array(9).fill(0),
    digital: 12.5,
    amount: 12.5
  });
});

test("mixed mode reads ordered cash counts and digital amount through the domain calculator", () => {
  const { card } = fakeCard({ mode: "mixed", digital: "12.50", counts: { 1000: 1, 50: 2 } });
  const movement = form.readMovement(card, helpers);
  assert.equal(movement.account, "Wallet");
  assert.deepEqual(movement.counts, [1, 0, 0, 0, 2, 0, 0, 0, 0]);
  assert.equal(movement.digital, 12.5);
  assert.equal(movement.amount, 1112.5);
});

test("cash mode ignores stale hidden digital values", () => {
  const { card } = fakeCard({ mode: "cash", digital: "999.99", counts: { 500: 2, 20: 1 } });
  const movement = form.readMovement(card, helpers);
  assert.equal(movement.digital, 0);
  assert.equal(movement.amount, 1020);
});

test("aggregate movement totals refresh each card and the selected total element", () => {
  const first = fakeCard({ mode: "digital", digital: "10.25" });
  const second = fakeCard({ mode: "cash", digital: "999", counts: { 500: 2 } });
  first.controls.set(".movement-value", { textContent: "" });
  second.controls.set(".movement-value", { textContent: "" });
  const container = { querySelectorAll: selector => selector === ".movement-card" ? [first.card, second.card] : [] };
  const totalElement = { textContent: "" };

  form.updateMovementTotals(container, totalElement, helpers);

  assert.equal(first.controls.get(".movement-value").textContent, "₱10.25");
  assert.equal(second.controls.get(".movement-value").textContent, "₱1000.00");
  assert.equal(totalElement.textContent, "₱1010.25");
});
