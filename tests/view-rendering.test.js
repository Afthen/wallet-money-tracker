const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const repoRoot = path.resolve(__dirname, "..");
const readRepoFile = file => fs.readFileSync(path.join(repoRoot, file), "utf8");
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
  const account = { displayName: name, total: 123.45, cash: 123.45, digital: 0, counts: denominations.map(() => 0) };
  const detail = view.renderAccountDetail("internal-key", account, helpers);
  const card = view.renderAccountCard("internal-key", account, helpers);
  assert.match(detail, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(card, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(detail, /account-detail-total">₱123\.45/);
  assert.match(detail, /class="account-detail"/);
  assert.doesNotMatch(detail, /account-composition/);
  assert.match(card, /account-balance">₱123\.45/);
  assert.doesNotMatch(detail + card, /<img/);
});

test("partition activity rendering omits redundant mode chips and escapes content", () => {
  const item = {
    id: "activity-1",
    date: "2026-01-02",
    description: "<script>alert(1)</script>",
    entries: [{ account: "wallet", displayName: "Wallet", counts: [1, 0, 0, 0, 0, 0, 0, 0, 2], digital: 25, amount: 1027 }]
  };
  const html = view.renderPartitionActivity(item, "wallet", helpers);
  assert.doesNotMatch(html, /data-movement-mode|movement-type-label|Cash \+ digital|Physical cash|Digital/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /\(1000\) 2 \+25/);
  assert.match(html, /\+₱1027\.00/);
  assert.doesNotMatch(html, /<script>/);
});

test("transaction rendering preserves signed movements and optional edit/delete controls", () => {
  const item = {
    id: "transaction-1",
    date: "2026-01-03",
    description: "Transfer <from> wallet",
    entries: [
      { account: "source", displayName: "Source", counts: Array(9).fill(0), digital: -50, amount: -50 },
      { account: "destination", displayName: "Destination", counts: [1, 0, 0, 0, 0, 0, 0, 0, 0], digital: 0, amount: 1000 }
    ]
  };
  const plain = view.renderTransaction(item, false, helpers);
  const actionable = view.renderTransaction(item, true, helpers);
  assert.match(plain, /#arrow-up-right-16/);
  assert.doesNotMatch(plain, /Movement details|data-edit|data-delete/);
  assert.match(plain, /Sat, Jan 03/);
  assert.match(plain, /\+₱950\.00/);
  assert.match(actionable, /#arrow-up-right-16/);
  assert.match(actionable, /<summary aria-label="Toggle movement details"/);
  assert.doesNotMatch(actionable, /<summary[^>]*>Movement details<\/summary>/);
  assert.match(actionable, /transaction-breakdown-row/);
  assert.match(actionable, /-₱50\.00/);
  assert.doesNotMatch(actionable, /Physical cash|Digital balance|movement-type-label/);
  assert.match(actionable, /Source \+₱-50\.00|Source -₱50\.00|Source/);
  assert.match(actionable, /&lt;from&gt;/);
  assert.match(actionable, /data-edit="transaction-1"/);
  assert.match(actionable, /data-delete="transaction-1"/);
  assert.match(actionable, /aria-label="Edit transaction"/);
  assert.match(actionable, /aria-label="Delete transaction"/);
});

test("transaction dates use one consistent compact title-case format", () => {
  const full = view.formatTransactionDate("2026-01-03");
  const compact = view.formatTransactionDate("2026-01-03", true);
  assert.equal(full, "Sat, Jan 03");
  assert.equal(compact, full);
  assert.doesNotMatch(full, /2026|SAT|JAN/);
  assert.equal(view.formatTransactionDate("not-a-date"), "not-a-date");
});



test("screen headings avoid redundant eyebrow and currency labels", () => {
  const html = readRepoFile("index.html");
  assert.doesNotMatch(html, /class="eyebrow"|class="hero-currency"/);
});

test("transaction date inputs share the preferred title-case display while retaining native date controls", () => {
  const html = readRepoFile("index.html");
  const app = readRepoFile("js/app.js");
  assert.match(html, /id="dateInputDisplay"/);
  assert.match(html, /id="editDateDisplay"/);
  assert.match(html, /id="dateInput" type="date"/);
  assert.match(html, /id="editDate" type="date"/);
  assert.match(app, /function syncTransactionDateDisplays\(\)/);
  assert.match(app, /formatDateFilterDisplay\(input\.value\)/);
});

test("movement-card template preserves denomination inputs and escapes the partition value", () => {
  const account = 'Wallet <img src=x onerror=alert(1)>';
  const html = view.renderMovementTemplate(account, helpers);
  assert.equal((html.match(/data-denom="/g) || []).length, 9);
  assert.deepEqual([...html.matchAll(/data-denom="(\d+)"/g)].map(match => Number(match[1])), [...denominations].reverse());
  assert.equal((html.match(/value="0"/g) || []).length, 10);
  assert.match(html, /value="Wallet &lt;img src=x onerror=alert\(1\)&gt;"/);
  assert.match(html, /aria-label="Partition name"/);
  assert.match(html, /class="partition-type-input"/);
  assert.match(html, /option value="physical" selected>Physical/);
  assert.match(html, /Digital amount/);
  assert.match(html, /#dash-16/);
  assert.match(html, /#plus-16/);
  assert.match(html, /#x-16/);
  assert.match(html, /class="movement-value">₱0\.00/);
  assert.doesNotMatch(html, /Movement total/);
  assert.match(html, /data-denom-step="-1"/);
  assert.match(html, /data-denom-step="1"/);
  assert.doesNotMatch(html, /movement-mode|denom-details/);
  assert.doesNotMatch(html, /<img/);
});

test("ledger view filters by text, inclusive dates, and account while preserving newest-first order", () => {
  const records = [
    { id: "rent", date: "2026-01-01", description: "Monthly Rent", entries: [{ account: "wallet", displayName: "Wallet" }], createdAt: "2026-01-01T00:00:00.000Z" },
    { id: "groceries", date: "2026-01-03", description: "Groceries", entries: [{ account: "cash", displayName: "Cash" }], createdAt: "2026-01-03T00:00:00.000Z" },
    { id: "topup", date: "2026-01-02", description: "Wallet top-up", entries: [{ account: "wallet", displayName: "Wallet" }], createdAt: "2026-01-02T00:00:00.000Z" },
    { id: "legacy", date: "2025-12-31", description: "Legacy wallet", entries: [{ account: "Wallet" }], imported: true, sourceRow: 1 }
  ];
  const rendered = [];
  const model = view.buildLedgerView(records, "wallet", "2026-01-01", "2026-01-02", "wallet", 1, {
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
  const records = [{ id: "cash", date: "2026-02-01", description: "Deposit", entries: [{ account: "emergency fund", displayName: "Emergency Fund" }], createdAt: "2026-02-01T00:00:00.000Z" }];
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

test("reconciliation result renders balanced totals and zero variance", () => {
  const html = view.renderReconciliationResult({
    expectedTotal: 150,
    countedTotal: 150,
    variance: 0,
    denominationDetails: [{ denomination: 50, expected: 3, counted: 3, difference: 0 }]
  }, helpers);
  assert.match(html, /class="reconcile-variance balanced">Balanced · ₱0\.00/);
  assert.match(html, /class="reconcile-match-note">All denomination counts match\./);
  assert.doesNotMatch(html, /reconcile-mismatches/);
});

test("reconciliation result renders positive overage and denomination mismatch", () => {
  const html = view.renderReconciliationResult({
    expectedTotal: 100,
    countedTotal: 150,
    variance: 50,
    denominationDetails: [{ denomination: 50, expected: 2, counted: 3, difference: 1 }]
  }, helpers);
  assert.match(html, /class="reconcile-variance unbalanced">Over by ₱50\.00/);
  assert.match(html, /Ledger 2 · Counted 3 · \+1/);
});

test("reconciliation result renders negative shortage with signed denomination difference", () => {
  const html = view.renderReconciliationResult({
    expectedTotal: 150,
    countedTotal: 100,
    variance: -50,
    denominationDetails: [{ denomination: 50, expected: 3, counted: 2, difference: -1 }]
  }, helpers);
  assert.match(html, /class="reconcile-variance unbalanced">Short by ₱50\.00/);
  assert.match(html, /Ledger 3 · Counted 2 · -1/);
});

test("reconciliation result preserves the supplied denomination order", () => {
  const html = view.renderReconciliationResult({
    expectedTotal: 600,
    countedTotal: 700,
    variance: 100,
    denominationDetails: [
      { denomination: 500, expected: 1, counted: 0, difference: -1 },
      { denomination: 100, expected: 1, counted: 2, difference: 1 }
    ]
  }, helpers);
  assert.ok(html.indexOf("<span>₱500</span>") < html.indexOf("<span>₱100</span>"));
  assert.match(html, /Ledger 1 · Counted 0 · -1/);
  assert.match(html, /Ledger 1 · Counted 2 · \+1/);
});

test("reconciliation controls escape partition names in both option value and label", () => {
  const controls = view.renderReconciliationControls([{ account: "malicious", displayName: '<img src=x onerror="alert(1)">' }, { account: "food & bills", displayName: "Food & Bills" }], denominations, escapeHTML);
  assert.match(controls.accountsHTML, /value="malicious"/);
  assert.match(controls.accountsHTML, />&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;<\/option>/);
  assert.match(controls.accountsHTML, /value="food &amp; bills">Food &amp; Bills/);
  assert.doesNotMatch(controls.accountsHTML, /<img/);
});

test("reconciliation controls render all nine denomination inputs in supplied order", () => {
  const controls = view.renderReconciliationControls([{ account: "wallet", displayName: "Wallet" }], denominations, escapeHTML);
  const values = [...controls.denominationsHTML.matchAll(/data-count-denom="(\d+)"/g)].map(match => Number(match[1]));
  assert.deepEqual(values, denominations);
  assert.equal(values.length, 9);
  assert.equal((controls.denominationsHTML.match(/class="denom-field"/g) || []).length, 9);
  assert.match(controls.denominationsHTML, /type="number" min="0" step="1" inputmode="numeric" data-count-denom="1000" placeholder="Count"/);
  assert.match(controls.denominationsHTML, /type="number" min="0" step="1" inputmode="numeric" data-count-denom="1" placeholder="Count"/);
});

test("reconciliation controls preserve empty account and denomination lists", () => {
  const controls = view.renderReconciliationControls([], [], escapeHTML);
  assert.equal(controls.accountsHTML, "");
  assert.equal(controls.denominationsHTML, "");
});

test("partition detail renders the exact missing-partition fallback", () => {
  const model = view.buildPartitionDetailView("missing", null, [], {
    denominations,
    formatMoney,
    renderPartitionActivity: () => { throw new Error("No activity should be rendered."); }
  });
  assert.equal(model.name, "Partition unavailable");
  assert.equal(model.balance, "₱0.00");
  assert.equal(model.cashBalance, "₱0.00");
  assert.equal(model.digitalBalance, "₱0.00");
  assert.equal(model.denominationsHTML, '<p class="composition-empty">This partition is no longer in the ledger.</p>');
  assert.equal(model.activityHTML, '<div class="empty-state">No activity available.</div>');
  assert.equal(model.seeAllHidden, true);
});

test("partition detail formats cash, digital, and non-zero denominations", () => {
  const model = view.buildPartitionDetailView("wallet", {
    displayName: "Wallet",
    total: 1525.5,
    cash: 1500,
    digital: 25.5,
    counts: [1, 1, 0, 0, 0, 0, 0, 0, 0]
  }, [], {
    denominations,
    formatMoney,
    renderPartitionActivity: () => ""
  });
  assert.equal(model.name, "Wallet");
  assert.equal(model.balance, "₱1525.50");
  assert.equal(model.cashBalance, "₱1500.00");
  assert.equal(model.digitalBalance, "₱25.50");
  assert.equal(model.denominationsHTML, '<span>1 × ₱1000</span><span>1 × ₱500</span>');
  assert.equal(model.activityHTML, '<div class="empty-state">No transactions for this partition yet.</div>');
  assert.equal(model.seeAllHidden, true);
});

test("partition detail filters activity and preserves newest-first order with a 20-row limit", () => {
  const transactions = Array.from({ length: 22 }, (_, index) => ({
    id: "tx-" + index,
    date: "2026-01-" + String(index + 1).padStart(2, "0"),
    description: "Transaction " + index,
    entries: [{ account: index === 0 ? "other" : "wallet", displayName: index === 0 ? "Other" : "Wallet", counts: denominations.map(() => 0), digital: index }]
  }));
  const rendered = [];
  const model = view.buildPartitionDetailView("wallet", {
    displayName: "Wallet",
    total: 21,
    cash: 0,
    digital: 21,
    counts: denominations.map(() => 0)
  }, transactions, {
    denominations,
    formatMoney,
    renderPartitionActivity: item => {
      rendered.push(item.id);
      return '<article data-id="' + item.id + '"></article>';
    }
  });
  assert.equal(rendered.length, 20);
  assert.equal(rendered[0], "tx-21");
  assert.equal(rendered[19], "tx-2");
  assert.match(model.activityHTML, /data-id="tx-21"/);
  assert.doesNotMatch(model.activityHTML, /data-id="tx-1"/);
  assert.equal(model.seeAllHidden, false);
});

test("partition detail uses the no-cash message and hides see-all for empty activity", () => {
  const model = view.buildPartitionDetailView("wallet", {
    displayName: "Wallet",
    total: 10,
    cash: 0,
    digital: 10,
    counts: denominations.map(() => 0)
  }, [{ id: "other", date: "2026-01-01", description: "Other", entries: [{ account: "vault", displayName: "Vault", counts: denominations.map(() => 0), digital: 10 }] }], {
    denominations,
    formatMoney,
    renderPartitionActivity: () => ""
  });
  assert.equal(model.denominationsHTML, "");
  assert.equal(model.activityHTML, '<div class="empty-state">No transactions for this partition yet.</div>');
  assert.equal(model.seeAllHidden, true);
});

test("dashboard view model sorts partitions, escapes options, formats totals, and resets stale filters", () => {
  const accounts = {
    "wallet <main>": { displayName: "Wallet <Main>", total: 150, cash: 100, digital: 50, counts: denominations.map(() => 0), transactionCount: 2 },
    "food & bills": { displayName: "Food & Bills", total: 25.5, cash: 0, digital: 25.5, counts: denominations.map(() => 0), transactionCount: 1 }
  };
  const renderedCards = [];
  const renderedDetails = [];
  const model = view.buildDashboardViewModel(accounts, {
    total: 175.5, cash: 100, digital: 75.5
  }, [], "Removed partition", {
    escapeHTML,
    formatMoney,
    renderAccountCard: (name, account) => {
      renderedCards.push([name, account.total]);
      return '<article data-account="' + escapeHTML(name) + '">' + account.total + '</article>';
    },
    renderAccountDetail: (name, account) => {
      renderedDetails.push([name, account.total]);
      return '<section data-account="' + escapeHTML(name) + '"></section>';
    },
    renderTransaction: () => ""
  });
  assert.deepEqual(model.accountNames, ["Food & Bills", "Wallet <Main>"]);
  assert.equal(model.selectedAccount, "all");
  assert.equal(model.totalBalance, "₱175.50");
  assert.equal(model.totalCashBalance, "₱100.00");
  assert.equal(model.totalDigitalBalance, "₱75.50");
  assert.equal(model.accountCount, "2 partitions");
  assert.equal(model.transactionCount, "0 transactions");
  assert.match(model.accountNameListHTML, /value="Wallet &lt;Main&gt;"/);
  assert.match(model.accountNameListHTML, /value="Food &amp; Bills"/);
  assert.deepEqual(renderedCards, [["food & bills", 25.5], ["wallet <main>", 150]]);
  assert.deepEqual(renderedDetails, [["food & bills", 25.5], ["wallet <main>", 150]]);
  assert.match(model.accountGridHTML, /data-account="wallet &lt;main&gt;"/);
  assert.match(model.allAccountsHTML, /data-account="food &amp; bills"/);
});

test("dashboard separates zero-position history without hiding zero-total or explicitly empty partitions", () => {
  const zero = denominations.map(() => 0);
  const accounts = {
    dormant: { displayName: "Dormant", total: 0, cash: 0, digital: 0, counts: zero, transactionCount: 3 },
    offset: { displayName: "Offset", total: 0, cash: 100, digital: -100, counts: [1, ...zero.slice(1)], transactionCount: 2 },
    digital: { displayName: "Digital", total: 0, cash: 0, digital: 0.01, counts: zero, transactionCount: 1 },
    "new-empty": { displayName: "New empty", total: 0, cash: 0, digital: 0, counts: zero, transactionCount: 0 }
  };
  const renderedCards = [];
  const renderedDetails = [];
  const model = view.buildDashboardViewModel(accounts, {
    total: 0, cash: 100, digital: -100
  }, [], "dormant", {
    escapeHTML,
    formatMoney,
    renderAccountCard: (name, account) => {
      renderedCards.push(name);
      return '<article data-account="' + escapeHTML(name) + '">' + account.total + '</article>';
    },
    renderAccountDetail: (name, account) => {
      renderedDetails.push(name);
      return '<button data-account="' + escapeHTML(name) + '">' + escapeHTML(account.displayName) + '</button>';
    },
    renderTransaction: () => ""
  }, 6);
  assert.equal(model.selectedAccount, "dormant");
  assert.equal(model.totalBalance, "₱0.00");
  assert.equal(model.accountCount, "3 partitions");
  assert.equal(model.transactionCount, "6 transactions");
  assert.deepEqual(model.accountNames, ["Digital", "Dormant", "New empty", "Offset"]);
  assert.deepEqual(renderedCards, ["digital", "new-empty", "offset"]);
  assert.deepEqual([...renderedDetails].sort(), ["digital", "dormant", "new-empty", "offset"]);
  assert.doesNotMatch(model.accountGridHTML, /data-account="dormant"/);
  assert.match(model.accountGridHTML, /data-account="offset"/);
  assert.match(model.accountGridHTML, /data-account="new-empty"/);
  assert.match(model.accountNameListHTML, /value="Dormant"/);
  assert.ok(model.accountFilters.some(item => item.account === "dormant"));
  assert.match(model.allAccountsHTML, /<details class="inactive-partitions"/);
  assert.doesNotMatch(model.allAccountsHTML, /<details[^>]*\bopen(?:=|\s|>)/);
  assert.match(model.allAccountsHTML, /Inactive \/ history/);
  assert.match(model.allAccountsHTML, /class="inactive-count">1</);
  assert.match(model.allAccountsHTML, /data-account="dormant"/);
});

test("dashboard keeps inactive history discoverable when no active partitions remain", () => {
  const model = view.buildDashboardViewModel({
    dormant: { displayName: "Dormant", total: 0, cash: 0, digital: 0, counts: denominations.map(() => 0), transactionCount: 1 }
  }, { total: 0, cash: 0, digital: 0 }, [], "all", {
    escapeHTML,
    formatMoney,
    renderAccountCard: () => { throw new Error("Inactive history must not render as an active card."); },
    renderAccountDetail: name => '<button data-account="' + name + '"></button>',
    renderTransaction: () => ""
  });
  assert.equal(model.accountCount, "0 partitions");
  assert.match(model.accountGridHTML, /No active partitions/);
  assert.match(model.allAccountsHTML, /<details class="inactive-partitions"/);
  assert.match(model.allAccountsHTML, /data-account="dormant"/);
});

test("dashboard view model preserves a valid selected partition and singular count", () => {
  const model = view.buildDashboardViewModel({
    wallet: { displayName: "Wallet", total: 1, cash: 1, digital: 0, counts: [1, ...denominations.slice(1).map(() => 0)], transactionCount: 1 }
  }, { total: 1, cash: 1, digital: 0 }, [], "wallet", {
    escapeHTML,
    formatMoney,
    renderAccountCard: name => name,
    renderAccountDetail: name => name,
    renderTransaction: () => ""
  });
  assert.equal(model.selectedAccount, "wallet");
  assert.equal(model.accountCount, "1 partition");
  assert.equal(model.accountGridHTML, "wallet");
  assert.equal(model.allAccountsHTML, "wallet");
  assert.doesNotMatch(model.accountGridHTML, /empty-state-action/);
  assert.doesNotMatch(model.allAccountsHTML, /empty-state-action/);
});

test("dashboard view model renders the six newest transactions only", () => {
  const transactions = Array.from({ length: 8 }, (_, index) => ({
    id: "recent-" + index,
    date: "2026-01-01",
    description: "Recent " + index,
    entries: [{ account: "wallet", displayName: "Wallet", counts: denominations.map(() => 0), digital: index }]
  }));
  const rendered = [];
  const model = view.buildDashboardViewModel({}, {
    total: 0, cash: 0, digital: 0
  }, transactions, "all", {
    escapeHTML,
    formatMoney,
    renderAccountCard: () => "",
    renderAccountDetail: () => "",
    renderTransaction: (item, actions) => {
      rendered.push({ id: item.id, actions });
      return '<article data-id="' + item.id + '"></article>';
    }
  });
  assert.deepEqual(rendered, [
    { id: "recent-7", actions: false },
    { id: "recent-6", actions: false },
    { id: "recent-5", actions: false },
    { id: "recent-4", actions: false },
    { id: "recent-3", actions: false },
    { id: "recent-2", actions: false }
  ]);
  assert.match(model.recentTransactionsHTML, /data-id="recent-7"/);
  assert.doesNotMatch(model.recentTransactionsHTML, /data-id="recent-1"/);
});

test("dashboard view model preserves exact empty states", () => {
  const model = view.buildDashboardViewModel({}, {
    total: 0, cash: 0, digital: 0
  }, [], "all", {
    escapeHTML,
    formatMoney,
    renderAccountCard: () => { throw new Error("No account should be rendered."); },
    renderAccountDetail: () => { throw new Error("No account should be rendered."); },
    renderTransaction: () => { throw new Error("No transaction should be rendered."); }
  });
  assert.equal(model.accountCount, "0 partitions");
  assert.equal(model.accountGridHTML, '<div class="empty-state"><p>No partitions yet. Add your first transaction to start tracking.</p><button type="button" class="primary-button empty-state-action" data-screen="addScreen">Add first transaction</button></div>');
  assert.equal(model.accountNameListHTML, "");
  assert.equal(model.allAccountsHTML, '<div class="empty-state"><p>No partitions yet. Add your first transaction to start tracking.</p><button type="button" class="primary-button empty-state-action" data-screen="addScreen">Add first transaction</button></div>');
  assert.equal(model.recentTransactionsHTML, '<div class="empty-state">Your transactions will appear here after your first entry.</div>');
});

test("account filter markup selects all and the active partition", () => {
  const all = view.renderAccountFilters([{ account: "wallet", displayName: "Wallet" }, { account: "vault", displayName: "Vault" }], "all", escapeHTML);
  assert.match(all, /class="filter-chip selected" data-account="all">All partitions/);
  assert.match(all, /class="filter-chip " data-account="wallet">Wallet/);
  const wallet = view.renderAccountFilters([{ account: "wallet", displayName: "Wallet" }, { account: "vault", displayName: "Vault" }], "wallet", escapeHTML);
  assert.match(wallet, /class="filter-chip " data-account="all">All partitions/);
  assert.match(wallet, /class="filter-chip selected" data-account="wallet">Wallet/);
  assert.match(wallet, /class="filter-chip " data-account="vault">Vault/);
});

test("account filter markup escapes partition names in data attributes and labels", () => {
  const html = view.renderAccountFilters([{ account: "malicious", displayName: '<img src=x onerror="alert(1)">' }, { account: "food & bills", displayName: "Food & Bills" }], "food & bills", escapeHTML);
  assert.match(html, /data-account="malicious">&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /class="filter-chip selected" data-account="food &amp; bills">Food &amp; Bills/);
  assert.doesNotMatch(html, /<img/);
});

test("account filters retain the all-partitions chip when no partitions exist", () => {
  assert.equal(view.renderAccountFilters([], "all", escapeHTML), '<button class="filter-chip selected" data-account="all">All partitions</button>');
});

test("description suggestions escape option values and preserve order", () => {
  const html = view.renderDescriptionSuggestions(['<script>alert(1)</script>', "Food & Bills"], escapeHTML);
  assert.equal(html, '<option value="&lt;script&gt;alert(1)&lt;/script&gt;"></option><option value="Food &amp; Bills"></option>');
  assert.equal(view.renderDescriptionSuggestions([], escapeHTML), "");
});

test("ledger view groups records by normalized calendar day and keeps unknown dates explicit", () => {
  const records = [
    { id: "older", date: "2026-01-01", description: "Older", entries: [{ account: "Wallet" }], createdAt: "2026-01-01T10:00:00.000Z" },
    { id: "newer-a", date: "2026-01-02", description: "Newer A", entries: [{ account: "Wallet" }], createdAt: "2026-01-02T10:00:00.000Z" },
    { id: "newer-b", date: "2026-01-02", description: "Newer B", entries: [{ account: "Wallet" }], createdAt: "2026-01-02T09:00:00.000Z" },
    { id: "unknown", date: "not a date", description: "Unknown", entries: [{ account: "Wallet" }], createdAt: "2026-01-03T10:00:00.000Z" }
  ];
  const model = view.buildLedgerView(records, "", "", "", "all", 50, {
    matchesDateRange: () => true,
    transactionDateKey: value => /^2026-01-[0-9]{2}$/.test(value) ? value : "",
    formatDateHeading: key => key ? "Day " + key : "Date unavailable",
    renderTransaction: item => '<article data-id="' + item.id + '"></article>'
  });
  const newerGroup = model.html.indexOf("Day 2026-01-02");
  const olderGroup = model.html.indexOf("Day 2026-01-01");
  const unknownGroup = model.html.indexOf("Date unavailable");
  assert.ok(newerGroup >= 0 && newerGroup < olderGroup && olderGroup < unknownGroup);
  assert.equal((model.html.match(/class="ledger-day-group"/g) || []).length, 3);
  assert.equal((model.html.match(/data-id="newer-/g) || []).length, 2);
  assert.match(model.html, /data-id="unknown"/);
});


test("dashboard separates hidden partitions while retaining their balances and history filters", () => {
  const zero = denominations.map(() => 0);
  const cards = [];
  const details = [];
  const model = view.buildDashboardViewModel({
    visible: { displayName: "Visible", total: 100, cash: 100, digital: 0, counts: [1, ...zero.slice(1)], transactionCount: 1 },
    hidden: { displayName: "Hidden", total: 50, cash: 0, digital: 50, counts: zero, transactionCount: 2, isHidden: true },
    "hidden-empty": { displayName: "Hidden empty", total: 0, cash: 0, digital: 0, counts: zero, transactionCount: 0, isHidden: true }
  }, { total: 150, cash: 100, digital: 50 }, [], "hidden", {
    escapeHTML,
    formatMoney,
    renderAccountCard: name => { cards.push(name); return '<article data-card="' + name + '"></article>'; },
    renderAccountDetail: name => { details.push(name); return '<button data-account="' + name + '"></button>'; },
    renderTransaction: () => ""
  });
  assert.equal(model.totalBalance, "₱150.00");
  assert.equal(model.accountCount, "1 partition");
  assert.equal(model.selectedAccount, "hidden");
  assert.deepEqual(cards, ["visible"]);
  assert.deepEqual([...details].sort(), ["hidden", "hidden-empty", "visible"]);
  assert.match(model.accountGridHTML, /data-card="visible"/);
  assert.doesNotMatch(model.accountGridHTML, /data-card="hidden"/);
  assert.match(model.allAccountsHTML, /<details class="hidden-partitions"/);
  assert.match(model.allAccountsHTML, /Hidden partitions/);
  assert.match(model.allAccountsHTML, /data-account="hidden"/);
  assert.ok(model.accountFilters.some(item => item.account === "hidden"));
});

test("dashboard offers partition management when every partition is hidden", () => {
  const model = view.buildDashboardViewModel({
    hidden: { displayName: "Hidden", total: 5, cash: 5, digital: 0, counts: [0, 0, 0, 0, 1, 0, 0, 0, 0], transactionCount: 1, isHidden: true }
  }, { total: 5, cash: 5, digital: 0 }, [], "all", {
    escapeHTML,
    formatMoney,
    renderAccountCard: () => { throw new Error("Hidden partitions must not render as active cards."); },
    renderAccountDetail: name => '<button data-account="' + name + '"></button>',
    renderTransaction: () => ""
  });
  assert.match(model.accountGridHTML, /All partitions are hidden/);
  assert.match(model.accountGridHTML, /data-manage-partitions/);
  assert.match(model.allAccountsHTML, /<details class="hidden-partitions"/);
});


test("digital reconciliation renders exact-cent expected, counted, and variance values", () => {
  const balanced = view.renderDigitalReconciliationResult(12345, 12345, { formatMoney });
  assert.match(balanced, /Ledger digital<b>₱123\.45/);
  assert.match(balanced, /Counted digital<b>₱123\.45/);
  assert.match(balanced, /Balanced · ₱0\.00/);
  const short = view.renderDigitalReconciliationResult(12345, 12000, { formatMoney });
  assert.match(short, /Short by ₱3\.45/);
  const over = view.renderDigitalReconciliationResult(12345, 13000, { formatMoney });
  assert.match(over, /Over by ₱6\.55/);
});


test("the app uses a single self-contained Octicons sprite for interface controls", () => {
  const html = readRepoFile("index.html");
  const view = readRepoFile("src/view.ts");
  const app = readRepoFile("js/app.js");
  const symbols = new Set([...html.matchAll(/<symbol id="([^"]+)"/g)].map(match => match[1]));
  const references = [...(html + view + app).matchAll(/href="#([a-z0-9-]+)"/g)].map(match => match[1]);
  assert.ok(symbols.size >= 12, "the shared Octicons sprite should contain the interface icon set");
  assert.ok(references.length >= 10, "navigation and movement controls should use sprite references");
  for (const reference of references) assert.ok(symbols.has(reference), "missing Octicon symbol: " + reference);
  assert.doesNotMatch(html, /[⌕⇄←⌂▤◫↗↘‹›＋]/, "navigation and date controls must not use Unicode pictograms");
  assert.match(readRepoFile("icons/OCTICONS-LICENSE.md"), /MIT License/);
});

test("dark appearance is genuinely ink-black and typography remains compact", () => {
  const css = readRepoFile("css/app.css");
  const html = readRepoFile("index.html");
  assert.match(css, /--paper:#000/);
  assert.match(css, /--card:#080a0e/);
  assert.match(css, /--surface-soft:#101319/);
  assert.match(css, /font:700 22px var\(--font-body\)/);
  assert.match(css, /font-size:12px/);
  assert.match(html, /id="themePreference"/);
  assert.match(html, /value="dark"/);
});

test("date entry and transfer affordances stay neutral and accessible", () => {
  const html = readRepoFile("index.html");
  assert.match(html, /class="date-input-wrap"/);
  assert.match(html, /id="dateInput" type="date" required/);
  assert.match(html, /id="editDate" type="date" required/);
  assert.match(html, /id="guidedTransferButton"[^>]*>Transfer</);
  assert.match(html, /Move value between two partitions/);
  assert.doesNotMatch(html, /Set up a digital transfer|Move money between two digital partitions/);
});

test("entry movements are responsive columns and home and Activity rows remain compact", () => {
  const css = readRepoFile("css/app.css");
  const app = readRepoFile("js/app.js");
  const view = readRepoFile("src/view.ts");
  assert.match(css, /#movementRows\{display:grid/);
  assert.match(css, /@media\(min-width:680px\)\{#movementRows\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}\}/);
  assert.match(app, /const showAllColumns = containerId === "movementRows"/);
  assert.match(view, /const breakdown = actions/);
  assert.match(view, /<details class="transaction-breakdown"><summary aria-label="Toggle movement details"/);
  assert.doesNotMatch(view, /<summary[^>]*>Movement details<\/summary>/);
  assert.match(view, /const metadata = actions/);
  assert.match(view, /formatTransactionDate\(item\.date, true\)/);
});

test("service worker source and generated runtime advance together", () => {
  assert.match(readRepoFile("src/service-worker.ts"), /wallet-money-tracker-v62/);
  assert.match(readRepoFile("service-worker.js"), /wallet-money-tracker-v62/);
});


test("Ledger edit and delete controls are icon-only with accessible names", () => {
  const item = {
    id: "icon-actions", date: "2026-01-03", description: "Icon actions",
    entries: [{ account: "wallet", displayName: "Wallet", counts: Array(9).fill(0), digital: 10 }]
  };
  const html = view.renderTransaction(item, true, helpers);
  assert.match(html, /class="icon-action"[^>]*aria-label="Edit transaction"/);
  assert.match(html, /class="icon-action"[^>]*aria-label="Delete transaction"/);
  assert.doesNotMatch(html, />Edit<|>Delete</);
});
