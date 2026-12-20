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
  return { card, controls, numericControls };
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

function fakeMovementCard({ account = "Wallet", digital = "0", counts = {} } = {}) {
  const listeners = {};
  const controls = new Map();
  const makeInput = value => ({
    value,
    addEventListener: (name, callback) => { listeners.input = callback; },
    setAttribute(name, next) { this[name] = next; },
    removeAttribute(name) { delete this[name]; }
  });
  const removeButton = { addEventListener: (name, callback) => { listeners.remove = callback; } };
  const movementValue = { textContent: "" };
  controls.set(".remove-movement", removeButton);
  controls.set(".movement-value", movementValue);
  controls.set(".account-input", { value: account });
  const digitalInput = makeInput(digital);
  controls.set(".digital-input", digitalInput);
  const denominationInputs = [];
  for (const denomination of denominations) {
    const input = makeInput(String(counts[denomination] ?? 0));
    controls.set('[data-denom="' + denomination + '"]', input);
    denominationInputs.push(input);
  }
  const stepperInput = controls.get('[data-denom="1"]');
  const stepper = {
    dataset: { denomStep: "1" },
    addEventListener: (name, callback) => { listeners.step = callback; },
    closest: () => ({ querySelector: () => stepperInput })
  };
  const inputs = [digitalInput, ...denominationInputs];
  const card = {
    dataset: {},
    parentNode: null,
    querySelector: selector => controls.get(selector) || null,
    querySelectorAll: selector => selector === "input" || selector === "[data-denom], .digital-input"
      ? inputs
      : selector === "[data-denom-step]" ? [stepper] : [],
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
  let allowValuedRemoval = true;
  const confirmations = [];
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
    confirm: message => { confirmations.push(message); return allowValuedRemoval; },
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
  assert.equal(confirmations.length, 0);

  const third = form.addMovementRow(rows, "Cash reserve", rowHelpers);
  cards[2].controls.get(".digital-input").value = "10";
  allowValuedRemoval = false;
  cards[2].listeners.remove();
  assert.equal(rows.children.length, 2, "a declined confirmation must preserve the valued movement");
  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0], /remove this partition movement and its entered value/i);
  allowValuedRemoval = true;
  cards[2].listeners.remove();
  assert.equal(rows.children.length, 1, "an accepted confirmation removes the valued movement");
  assert.equal(confirmations.length, 2);
  assert.equal(rows.children[0], second);
  assert.ok(third);
});


test("digital amounts accept exact decimal cents and reject positive or negative sub-cent values", () => {
  for (const digital of ["0.001", "-0.001", "0.009", "-0.009", "1e-3", "Infinity", "NaN", "90071992547409.92"]) {
    const { card } = fakeCard({ digital });
    assert.throws(() => form.readMovement(card, helpers), /decimal notation|whole cents|safe integer-cent/);
  }
  for (const [digital, expected] of [["0.1", 0.1], ["0.01", 0.01], ["1", 1], ["1.0", 1], ["1.00", 1], ["-12.34", -12.34]]) {
    const { card } = fakeCard({ digital });
    assert.equal(form.readMovement(card, helpers).digital, expected);
  }
});

test("movement totals visibly flag invalid cents without throwing during editing", () => {
  const invalid = fakeCard({ digital: "0.001" });
  const container = { querySelectorAll: selector => selector === ".movement-card" ? [invalid.card] : [] };
  const total = { textContent: "" };
  assert.doesNotThrow(() => form.updateMovementTotals(container, total, helpers));
  assert.equal(invalid.card.dataset.invalid, "true");
  assert.equal(total.textContent, "Check amounts");
  assert.equal(invalid.controls.get(".digital-input")["aria-invalid"], "true");
});
