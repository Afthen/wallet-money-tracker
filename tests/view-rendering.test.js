const test = require("node:test");
const assert = require("node:assert/strict");
require("../js/view.js");

const view = globalThis.WalletView;
const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
const escapeHTML = value => String(value).replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[character]);
const formatMoney = value => "₱" + Number(value).toFixed(2);
const signedMoney = value => (value > 0 ? "+" : value < 0 ? "-" : "") + formatMoney(Math.abs(value));
const entryAmount = entry => entry.amount;
const numeric = value => Number(value) || 0;
const transactionNet = item => item.entries.reduce((sum, entry) => sum + entry.amount, 0);
const inferMovementMode = entry => {
  const cash = entry.counts.some(count => numeric(count) !== 0);
  const digital = numeric(entry.digital) !== 0;
  return cash && digital ? "mixed" : cash ? "cash" : "digital";
};
const helpers = { denominations, escapeHTML, formatMoney, signedMoney, entryAmount, numeric, transactionNet, inferMovementMode };

test("account rendering escapes partition names and preserves balance presentation", () => {
  const name = '<img src=x onerror=alert(1)>';
  const detail = view.renderAccountDetail(name, { total: 123.45 }, helpers);
  const card = view.renderAccountCard(name, 123.45, helpers);
  assert.match(detail, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(card, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(detail, /account-detail-total">₱123\.45/);
  assert.match(card, /account-balance">₱123\.45/);
  assert.doesNotMatch(detail + card, /<img/);
});

test("partition activity rendering retains movement mode and escaped content", () => {
  const item = {
    id: "activity-1",
    date: "2026-01-02",
    description: "<script>alert(1)</script>",
    entries: [{ account: "Wallet", counts: [1, 0, 0, 0, 0, 0, 0, 0, 0], digital: 25, amount: 1025 }]
  };
  const html = view.renderPartitionActivity(item, "Wallet", helpers);
  assert.match(html, /data-movement-mode="mixed"/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /Physical cash|Cash \+ digital/);
  assert.match(html, /\+₱1025\.00/);
  assert.doesNotMatch(html, /<script>/);
});

test("transaction rendering preserves signed movements and optional edit/delete controls", () => {
  const item = {
    id: "transaction-1",
    date: "2026-01-03",
    description: "Transfer <from> wallet",
    entries: [
      { account: "Source", counts: Array(9).fill(0), digital: -50, amount: -50 },
      { account: "Destination", counts: [1, 0, 0, 0, 0, 0, 0, 0, 0], digital: 0, amount: 1000 }
    ]
  };
  const plain = view.renderTransaction(item, false, helpers);
  const actionable = view.renderTransaction(item, true, helpers);
  assert.match(plain, /transaction-icon">↗/);
  assert.match(plain, /&lt;from&gt;/);
  assert.match(plain, /-₱50\.00/);
  assert.doesNotMatch(plain, /data-edit|data-delete/);
  assert.match(actionable, /data-edit="transaction-1"/);
  assert.match(actionable, /data-delete="transaction-1"/);
  assert.match(actionable, /aria-label="Edit transaction"/);
  assert.match(actionable, /aria-label="Delete transaction"/);
});

test("movement-card template preserves denomination inputs and escapes the partition value", () => {
  const account = 'Wallet <img src=x onerror=alert(1)>';
  const html = view.renderMovementTemplate(account, helpers);
  assert.equal((html.match(/data-denom="/g) || []).length, 9);
  assert.deepEqual([...html.matchAll(/data-denom="(\d+)"/g)].map(match => Number(match[1])), denominations);
  assert.equal((html.match(/value="0"/g) || []).length, 10);
  assert.match(html, /value="Wallet &lt;img src=x onerror=alert\(1\)&gt;"/);
  assert.match(html, /aria-label="Partition name"/);
  assert.match(html, /value="digital"/);
  assert.match(html, /class="denom-details" hidden/);
  assert.doesNotMatch(html, /<img/);
});

test("ledger view filters by text, inclusive dates, and account while preserving newest-first order", () => {
  const records = [
    { id: "rent", date: "2026-01-01", description: "Monthly Rent", entries: [{ account: "Wallet" }], createdAt: "2026-01-01T00:00:00.000Z" },
    { id: "groceries", date: "2026-01-03", description: "Groceries", entries: [{ account: "Cash" }], createdAt: "2026-01-03T00:00:00.000Z" },
    { id: "topup", date: "2026-01-02", description: "Wallet top-up", entries: [{ account: "Wallet" }], createdAt: "2026-01-02T00:00:00.000Z" },
    { id: "legacy", date: "2025-12-31", description: "Legacy wallet", entries: [{ account: "Wallet" }], imported: true, sourceRow: 1 }
  ];
  const rendered = [];
  const model = view.buildLedgerView(records, "wallet", "2026-01-01", "2026-01-02", "Wallet", 1, {
    matchesDateRange: (value, start, end) => (!start || value >= start) && (!end || value <= end),
    renderTransaction: (item, actions) => {
      rendered.push({ id: item.id, actions });
      return '<article data-id="' + item.id + '" data-actions="' + actions + '"></article>';
    }
  });
  assert.equal(model.summary, "1 of 2 transactions shown");
  assert.equal(model.moreHidden, false);
  assert.equal(model.moreText, "Load more (1 remaining)");
  assert.match(model.html, /data-id="topup" data-actions="true"/);
  assert.deepEqual(rendered, [{ id: "topup", actions: true }]);
});

test("ledger view returns exact empty state and hides load-more when no records match", () => {
  const model = view.buildLedgerView([], "missing", "", "", "all", 50, {
    matchesDateRange: () => true,
    renderTransaction: () => { throw new Error("No transaction should be rendered."); }
  });
  assert.equal(model.summary, "0 of 0 transactions shown");
  assert.equal(model.html, '<div class="empty-state">No matching transactions.</div>');
  assert.equal(model.moreHidden, true);
  assert.equal(model.moreText, "Load more (0 remaining)");
});

test("ledger view searches partition names as well as descriptions", () => {
  const records = [{ id: "cash", date: "2026-02-01", description: "Deposit", entries: [{ account: "Emergency Fund" }], createdAt: "2026-02-01T00:00:00.000Z" }];
  const model = view.buildLedgerView(records, "emergency", "", "", "all", 50, {
    matchesDateRange: () => true,
    renderTransaction: item => '<article data-id="' + item.id + '"></article>'
  });
  assert.match(model.html, /data-id="cash"/);
  assert.equal(model.summary, "1 of 1 transactions shown");
});

test("ledger view clamps remaining count to zero below the page size", () => {
  const records = [
    { id: "one", date: "2026-02-01", description: "One", entries: [], createdAt: "2026-02-01T00:00:00.000Z" },
    { id: "two", date: "2026-02-02", description: "Two", entries: [], createdAt: "2026-02-02T00:00:00.000Z" }
  ];
  const model = view.buildLedgerView(records, "", "", "", "all", 50, {
    matchesDateRange: () => true,
    renderTransaction: item => '<article data-id="' + item.id + '"></article>'
  });
  assert.equal(model.summary, "2 of 2 transactions shown");
  assert.equal(model.moreHidden, true);
  assert.equal(model.moreText, "Load more (0 remaining)");
});
