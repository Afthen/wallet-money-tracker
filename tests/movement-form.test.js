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
  const card = { querySelector: selector => controls.get(selector) || null };
  return { card, controls };
}

test("account-only empty movements are replaceable but any monetary value is preserved", () => {
  const empty = { account: "Wallet", counts: Array(9).fill(0), digital: 0, amount: 0 };
  const digital = { account: "Wallet", counts: Array(9).fill(0), digital: 0.01, amount: 0.01 };
  const zeroNetCashExchange = {
    account: "Wallet",
    counts: [1, -2, 0, 0, 0, 0, 0, 0, 0],
    digital: 0,
    amount: 0
  };

  assert.equal(form.hasMonetaryValues([empty]), false);
  assert.equal(form.hasMonetaryValues([digital]), true);
  assert.equal(form.hasMonetaryValues([zeroNetCashExchange]), true);
});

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

function fakeMovementCard() {
  const listeners = {};
  const controls = new Map();
  const removeButton = { addEventListener: (name, callback) => { listeners.remove = callback; } };
  const modeSelect = {
    value: "mixed",
    addEventListener: (name, callback) => { listeners.mode = callback; }
  };
  const digitalField = { hidden: false };
  const denominationDetails = { hidden: false, open: true };
  const movementValue = { textContent: "" };
  controls.set(".remove-movement", removeButton);
  controls.set(".movement-mode", modeSelect);
  controls.set(".digital-field", digitalField);
  controls.set(".denom-details", denominationDetails);
  controls.set(".movement-value", movementValue);
  const input = { addEventListener: (name, callback) => { listeners.input = callback; } };
  const card = {
    parentNode: null,
    querySelector: selector => controls.get(selector) || null,
    querySelectorAll: selector => selector === "input" ? [input] : [],
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        this.parentNode = null;
      }
    }
  };
  return { card, controls, listeners, input, movementValue };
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

test("movement row creation initializes mode, wires local events, and protects the final row", () => {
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
  assert.equal(cards[0].controls.get(".movement-mode").value, "digital");
  assert.equal(cards[0].controls.get(".digital-field").hidden, false);
  assert.equal(cards[0].controls.get(".denom-details").hidden, true);
  assert.equal(cards[0].controls.get(".denom-details").open, false);
  assert.equal(totalRefreshes, 1);

  cards[0].listeners.input();
  assert.equal(totalRefreshes, 2);

  cards[0].controls.get(".movement-mode").value = "mixed";
  cards[0].listeners.mode({ target: cards[0].controls.get(".movement-mode") });
  assert.equal(cards[0].controls.get(".denom-details").hidden, false);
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
