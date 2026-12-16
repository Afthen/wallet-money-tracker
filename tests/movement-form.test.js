const test = require("node:test");
const assert = require("node:assert/strict");
const domain = require("../js/domain.js");
require("../js/movement-form.js");

const form = globalThis.WalletMovementForm;
const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
const helpers = {
  denominations,
  numeric: domain.numeric,
  entryAmount: entry => domain.entryAmount(entry, denominations),
  formatMoney: value => "₱" + Number(value).toFixed(2)
};

function fakeCard({ account = " Wallet ", digital = "0", counts = {} } = {}) {
  const controls = new Map([
    [".digital-input", { value: digital }],
    [".account-input", { value: account }],
    [".movement-value", { textContent: "" }]
  ]);
  for (const denomination of denominations) {
    controls.set('[data-denom="' + denomination + '"]', { value: String(counts[denomination] ?? 0) });
  }
  const numericControls = [...controls.entries()]
    .filter(([selector]) => selector.startsWith('[data-denom="') || selector === ".digital-input")
    .map(([, input]) => {
      input.setAttribute = (name, value) => { input[name] = value; };
      input.removeAttribute = name => { delete input[name]; };
      return input;
    });
  const card = {
    dataset: {},
    querySelector: selector => controls.get(selector) || null,
    querySelectorAll: selector => selector === "[data-denom], .digital-input" ? numericControls : []
  };
  return { card, controls };
}

test("account-only empty movements are replaceable but monetary and zero-net cash exchanges are preserved", () => {
  const empty = { account: "Wallet", counts: Array(9).fill(0), digital: 0, amount: 0 };
  const digital = { account: "Wallet", counts: Array(9).fill(0), digital: 0.01, amount: 0.01 };
  const zeroNetCashExchange = { account: "Wallet", counts: [1, -2, 0, 0, 0, 0, 0, 0, 0], digital: 0, amount: 0 };
  assert.equal(form.hasMonetaryValues([empty]), false);
  assert.equal(form.hasMonetaryValues([digital]), true);
  assert.equal(form.hasMonetaryValues([zeroNetCashExchange]), true);
});

test("unified composition reads exact digital value and every cash denomination", () => {
  const { card } = fakeCard({ digital: "12.50", counts: { 1000: 1, 50: 2, 1: 3 } });
  const movement = form.readMovement(card, helpers);
  assert.equal(movement.account, "Wallet");
  assert.deepEqual(movement.counts, [1, 0, 0, 0, 2, 0, 0, 0, 3]);
  assert.equal(movement.digital, 12.5);
  assert.equal(movement.amount, 1115.5);
});

test("cash-only composition is represented by zero digital value", () => {
  const { card } = fakeCard({ counts: { 500: 2, 20: 1 } });
  const movement = form.readMovement(card, helpers);
  assert.equal(movement.digital, 0);
  assert.equal(movement.amount, 1020);
});

test("digital-only composition is represented by zero cash counts", () => {
  const { card } = fakeCard({ digital: "0.01" });
  const movement = form.readMovement(card, helpers);
  assert.deepEqual(movement.counts, Array(9).fill(0));
  assert.equal(movement.digital, 0.01);
  assert.equal(movement.amount, 0.01);
});

test("aggregate movement totals refresh each card and the selected total element", () => {
  const first = fakeCard({ digital: "10.25" });
  const second = fakeCard({ counts: { 500: 2 } });
  const container = { querySelectorAll: selector => selector === ".movement-card" ? [first.card, second.card] : [] };
  const totalElement = { textContent: "" };
  form.updateMovementTotals(container, totalElement, helpers);
  assert.equal(first.controls.get(".movement-value").textContent, "₱10.25");
  assert.equal(second.controls.get(".movement-value").textContent, "₱1000.00");
  assert.equal(totalElement.textContent, "₱1010.25");
});

function fakeMovementCard() {
  const listeners = {};
  const controls = new Map();
  const removeButton = { addEventListener: (name, callback) => { listeners.remove = callback; } };
  const movementValue = { textContent: "" };
  controls.set(".remove-movement", removeButton);
  controls.set(".movement-value", movementValue);
  const inputs = [{ value: "0", addEventListener: (name, callback) => { listeners.input = callback; } }];
  const stepperInput = { value: "0" };
  const stepper = {
    dataset: { denomStep: "1" },
    addEventListener: (name, callback) => { listeners.step = callback; },
    closest: () => ({ querySelector: () => stepperInput })
  };
  const card = {
    parentNode: null,
    querySelector: selector => controls.get(selector) || null,
    querySelectorAll: selector => selector === "input" ? inputs : selector === "[data-denom-step]" ? [stepper] : [],
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        this.parentNode = null;
      }
    }
  };
  return { card, controls, listeners, stepperInput };
}

function fakeRows() {
  return {
    children: [],
    appendChild(card) {
      card.parentNode = this;
      this.children.push(card);
    }
  };
}

test("movement row creation wires denomination steppers and protects the final row", () => {
  const rows = fakeRows();
  const cards = [];
  let totalRefreshes = 0;
  const rowHelpers = {
    ...helpers,
    createTemplateContainer() {
      const wrapper = { firstElementChild: null };
      Object.defineProperty(wrapper, "innerHTML", {
        set() {
          const fake = fakeMovementCard();
          wrapper.firstElementChild = fake.card;
          cards.push(fake);
        }
      });
      return wrapper;
    },
    renderTemplate: account => '<div data-account="' + account + '"></div>',
    updateTotals: () => { totalRefreshes += 1; }
  };
  const first = form.addMovementRow(rows, "Wallet", rowHelpers);
  assert.equal(rows.children.length, 1);
  assert.equal(first, cards[0].card);
  assert.equal(totalRefreshes, 1);
  cards[0].listeners.step();
  assert.equal(cards[0].stepperInput.value, "1");
  assert.equal(totalRefreshes, 2);
  cards[0].listeners.input();
  assert.equal(totalRefreshes, 3);
  const second = form.addMovementRow(rows, "Savings", rowHelpers);
  assert.equal(rows.children.length, 2);
  assert.equal(totalRefreshes, 4);
  cards[0].listeners.remove();
  assert.equal(rows.children.length, 1);
  assert.equal(totalRefreshes, 5);
  cards[1].listeners.remove();
  assert.equal(rows.children.length, 1);
  assert.equal(totalRefreshes, 5);
  assert.equal(rows.children[0], second);
});


test("movement input validation rejects malformed, fractional, non-finite, and unsafe values", () => {
  for (const digital of ["abc", "Infinity", "0.001", "90071992547410.00"]) {
    const { card } = fakeCard({ digital });
    assert.throws(() => form.readMovement(card, helpers), /valid number|whole cents|safe precision/);
  }
  for (const count of ["1.5", "abc", "Infinity", "9007199254740992"]) {
    const { card } = fakeCard({ counts: { 1000: count } });
    assert.throws(() => form.readMovement(card, helpers), /valid number|whole number/);
  }
});

test("blank values remain zero and valid negative outflows retain exact values", () => {
  const blank = fakeCard({ digital: "", counts: { 1000: "" } });
  const movement = form.readMovement(blank.card, helpers);
  assert.equal(movement.digital, 0);
  assert.equal(movement.counts[0], 0);

  const negative = fakeCard({ digital: "-12.34", counts: { 1000: -2 } });
  const outflow = form.readMovement(negative.card, helpers);
  assert.equal(outflow.digital, -12.34);
  assert.equal(outflow.counts[0], -2);
  assert.equal(outflow.amount, -2012.34);
});

test("invalid input is surfaced during editing without throwing from total refresh", () => {
  const invalid = fakeCard({ digital: "not-money" });
  const card = {
    dataset: {},
    querySelector: invalid.card.querySelector,
    querySelectorAll: selector => selector === "[data-denom], .digital-input"
      ? [{ setAttribute(name, value) { this[name] = value; }, removeAttribute(name) { delete this[name]; } }]
      : []
  };
  const container = { querySelectorAll: selector => selector === ".movement-card" ? [card] : [] };
  const total = { textContent: "" };
  assert.doesNotThrow(() => form.updateMovementTotals(container, total, helpers));
  assert.equal(card.dataset.invalid, "true");
  assert.equal(total.textContent, "Check amounts");
});
