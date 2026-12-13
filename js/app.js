const domainFunctions = typeof module !== "undefined" && module.exports
  ? require("./domain.js")
  : globalThis.WalletDomain;
if (typeof module !== "undefined" && module.exports) require("./storage.js");
const storageFunctions = globalThis.WalletStorage;
const viewFunctions = globalThis.WalletView;
const movementFormFunctions = globalThis.WalletMovementForm;
const uiControllerFunctions = typeof window !== "undefined"
  ? globalThis.WalletUIController
  : { showScreen: () => {}, toast: () => {} };
const reconciliationControllerFunctions = globalThis.WalletReconciliationController;
if (typeof module !== "undefined" && module.exports) require("./transaction-controller.js");
const transactionControllerFunctions = globalThis.WalletTransactionController;
const DENOMINATIONS = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
const $ = (id) => document.getElementById(id);
let transactions = [];
let recentTransactions = [];
let partitionTransactions = [];
let accountSummaries = [];
let totalTransactionCount = 0;
let selectedAccount = "all";
let ledgerLimit = 50;
let ledgerRenderRevision = 0;
let editingTransactionId = null;
let selectedPartition = null;
let pendingFormulaHistoryImport = null;

function getMeta(key) {
  return storageFunctions.getMeta(key);
}
function setMeta(key, value) {
  return storageFunctions.setMeta(key, value);
}
function getAllTransactions() {
  return storageFunctions.getAllTransactions();
}
function sortTransactions(records) {
  return domainFunctions.sortTransactions(records);
}
function saveTransaction(item) {
  return storageFunctions.saveTransaction(item);
}
function moneyNumber(value) {
  return domainFunctions.moneyNumber(value);
}
function numeric(value) {
  return domainFunctions.numeric(value);
}
function parseLegacyTSV(text) {
  return domainFunctions.parseLegacyTSV(text, DENOMINATIONS);
}


function parseFormulaHistoryTSV(text) {
  const normalized = text.replace(/^\uFEFF/, "");
  if (!/=ArrayFormula\s*\(/i.test(normalized.slice(0, 12000))) throw new Error("Choose the expected Google Sheets formula-version TSV export.");
  const rows = []; let row = [], field = "", quoted = false, quoteClosed = false;
  for (let index = 0; index < normalized.length; index++) {
    const character = normalized[index];
    if (quoted) {
      if (character === '"') {
        if (normalized[index + 1] === '"') { field += '"'; index++; }
        else { quoted = false; quoteClosed = true; }
      } else field += character;
      continue;
    }
    if (quoteClosed) {
      if (character === "\t") { row.push(field); field = ""; quoteClosed = false; }
      else if (character === "\n" || character === "\r") {
        row.push(field); rows.push(row); row = []; field = ""; quoteClosed = false;
        if (character === "\r" && normalized[index + 1] === "\n") index++;
      } else if (!/\s/.test(character)) throw new Error("Unexpected text after a quoted TSV cell.");
      continue;
    }
    if (character === '"') { if (field !== "") throw new Error("Unexpected quote inside an unquoted TSV cell."); quoted = true; }
    else if (character === "\t") { row.push(field); field = ""; }
    else if (character === "\n" || character === "\r") {
      row.push(field); rows.push(row); row = []; field = "";
      if (character === "\r" && normalized[index + 1] === "\n") index++;
    } else field += character;
  }
  if (quoted) throw new Error("The TSV contains an unfinished quoted cell.");
  if (field !== "" || row.length) { row.push(field); rows.push(row); }

  const headers = rows[1] || [], header = index => String(headers[index] || "").trim().toLowerCase();
  if (header(0) !== "date" || header(1) !== "description" || header(2) !== "partition") throw new Error("The TSV headers do not match the expected transaction ledger.");
  for (let index = 0; index < DENOMINATIONS.length; index++) {
    if (Number(String(headers[index + 3] || "").replace(/\D/g, "")) !== DENOMINATIONS[index]) throw new Error("The denomination columns do not match the wallet ledger.");
  }
  if (!header(12).includes("d") || !header(13).includes("amount") || !header(14).includes("net amount")) throw new Error("The digital, amount, and net-amount columns do not match the expected export.");

  const months = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const parseDate = value => {
    const match = String(value).trim().match(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat),\s*([A-Za-z]{3})\s+(\d{1,2})$/);
    if (!match || !months[match[2].toLowerCase()]) throw new Error("Unrecognized historical date: " + value);
    const month = months[match[2].toLowerCase()], day = Number(match[3]), date = new Date(Date.UTC(2026, month - 1, day));
    if (date.getUTCFullYear() !== 2026 || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day || weekdays[date.getUTCDay()] !== match[1]) throw new Error("Invalid 2026 calendar date or weekday: " + value);
    return "2026-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
  };
  const parseAmount = value => {
    const raw = String(value ?? "").trim();
    if (!raw || raw === "-" || raw === "—" || /^₱\s*-$/.test(raw)) return 0;
    if (raw.startsWith("=")) {
      const expression = raw.slice(1).replace(/\s/g, "");
      if (!/^[+-]?\d+(?:\.\d+)?(?:[+-]\d+(?:\.\d+)?)*$/.test(expression)) throw new Error("Unsupported arithmetic formula in a monetary cell.");
      return (expression.match(/[+-]?\d+(?:\.\d+)?/g) || []).reduce((sum, term) => sum + Number(term), 0);
    }
    const negative = /\([^)]*\)/.test(raw) || raw.startsWith("-"), number = Number(raw.replace(/[₱,\s()]/g, ""));
    if (!Number.isFinite(number)) throw new Error("Invalid monetary value in the TSV.");
    return negative ? -Math.abs(number) : number;
  };

  const candidates = []; let currentDate = "", current = null;
  let dateStarts = 0, movementCount = 0, zeroValueMovements = 0, blankPartitionMovements = 0, amountChecks = 0, netAmountChecks = 0;
  const finishCurrent = () => { if (current) candidates.push(current); current = null; };
  for (let index = 2; index < rows.length; index++) {
    const columns = rows[index] || []; while (columns.length < 17) columns.push("");
    const dateCell = (columns[0] || "").trim(), description = (columns[1] || "").trim(), partition = (columns[2] || "").trim();
    if (dateCell) { currentDate = parseDate(dateCell); dateStarts++; }
    if (description) {
      finishCurrent();
      if (!currentDate) throw new Error("A transaction has no explicit 2026 date at source row " + (index + 1) + ".");
      current = { id:"legacy-" + (candidates.length + 1), date:currentDate, description, entries:[], imported:true, sourceRow:index + 1, hasBlankPartition:false, sourceNetAmount:columns[14] || "" };
    }
    if (!current) continue;
    const counts = DENOMINATIONS.map((_, denominationIndex) => {
      const raw = (columns[3 + denominationIndex] || "").trim(); if (!raw) return 0;
      const count = Number(raw); if (!Number.isSafeInteger(count)) throw new Error("Invalid denomination count at source row " + (index + 1) + ".");
      return count;
    });
    const digital = parseAmount(columns[12]), digitalCents = Math.round(digital * 100);
    if (!Number.isSafeInteger(digitalCents) || Math.abs(digital * 100 - digitalCents) > 1e-7) throw new Error("Digital amount is not an exact whole-cent value at source row " + (index + 1) + ".");
    if (!counts.some(count => count !== 0) && digitalCents === 0) continue;
    movementCount++;
    if (!partition) { blankPartitionMovements++; current.hasBlankPartition = true; }
    const account = partition || description || current.description;
    if (!account) throw new Error("Missing partition name at source row " + (index + 1) + ".");
    const amount = counts.reduce((sum, count, i) => sum + count * DENOMINATIONS[i], 0) + digitalCents / 100;
    if (amount === 0) zeroValueMovements++;
    current.entries.push({ account, counts, digital:digitalCents / 100 });
    const sourceAmount = (columns[13] || "").trim();
    if (partition && sourceAmount && !sourceAmount.includes("ArrayFormula")) {
      amountChecks++;
      if (Math.abs(parseAmount(sourceAmount) - amount) > 0.001) throw new Error("Source amount does not reconcile at row " + (index + 1) + ".");
    }
  }
  finishCurrent();
  if (!candidates.length) throw new Error("No historical transactions were found in the TSV.");

  const transactions = candidates.map(candidate => {
    if (!candidate.date || !candidate.entries.length) throw new Error("An incomplete historical transaction was found at source row " + candidate.sourceRow + ".");
    if (!candidate.hasBlankPartition && candidate.sourceNetAmount.trim() && !candidate.sourceNetAmount.includes("ArrayFormula")) {
      netAmountChecks++;
      const net = candidate.entries.reduce((sum, entry) => sum + domainFunctions.entryAmount(entry, DENOMINATIONS), 0);
      if (Math.abs(parseAmount(candidate.sourceNetAmount) - net) > 0.001) throw new Error("Source transaction net does not reconcile at row " + candidate.sourceRow + ".");
    }
    return domainFunctions.validateTransactionRecord({ id:candidate.id, date:candidate.date, description:candidate.description, entries:candidate.entries, imported:true, sourceRow:candidate.sourceRow }, DENOMINATIONS);
  });

  const accountTotals = new Map();
  for (const transaction of transactions) for (const entry of transaction.entries) {
    let total = accountTotals.get(entry.account);
    if (!total) { total = { counts:Array(DENOMINATIONS.length).fill(0), digitalCents:0 }; accountTotals.set(entry.account, total); }
    entry.counts.forEach((count, index) => { total.counts[index] += count; });
    total.digitalCents += Math.round(entry.digital * 100);
  }
  const computedBalances = new Map();
  for (const [account, total] of accountTotals) {
    const balance = total.counts.reduce((sum, count, index) => sum + count * DENOMINATIONS[index], 0) + total.digitalCents / 100;
    if (Math.abs(balance) > 0.0001) computedBalances.set(account, balance);
  }
  const summaryBalances = new Map();
  for (const columns of rows) {
    const account = (columns[15] || "").trim(), balance = (columns[16] || "").trim();
    if (account && !account.startsWith("=") && /^[+-]?\d+(?:\.\d+)?$/.test(balance)) {
      if (summaryBalances.has(account)) throw new Error("The spreadsheet contains a duplicate ending-balance summary row.");
      summaryBalances.set(account, Number(balance));
    }
  }
  const summaryBalancesMatch = computedBalances.size === summaryBalances.size &&
    [...computedBalances].every(([account, balance]) => summaryBalances.has(account) && Math.abs(summaryBalances.get(account) - balance) <= 0.001);
  if (!summaryBalancesMatch) throw new Error("Reconstructed ending balances do not match the spreadsheet summary.");
  return { transactions, stats: {
    transactionCount:transactions.length, movementCount, accountCount:accountTotals.size, dateStarts,
    firstDate:transactions[0].date, lastDate:transactions[transactions.length - 1].date,
    zeroValueMovements, blankPartitionMovements, amountChecks, netAmountChecks,
    summaryBalanceCount:summaryBalances.size, summaryBalancesMatch
  }};
}

function entryAmount(entry) {
  return domainFunctions.entryAmount(entry, DENOMINATIONS);
}
function transactionNet(item) {
  return domainFunctions.transactionNet(item, DENOMINATIONS);
}
const transactionController = transactionControllerFunctions.create({
  createTransactionRecord: (id, date, description, entries, createdAt) => createTransactionRecord(id, date, description, entries, createdAt),
  mergeEditedTransaction: (current, description, date, entries) => mergeEditedTransaction(current, description, date, entries),
  validateTransactionRecord,
  buildDigitalTransfer: (source, destination, amount) => buildDigitalTransfer(source, destination, amount),
  hasMonetaryValues: movements => movementFormFunctions.hasMonetaryValues(movements),
  getTransaction: id => storageFunctions.getTransaction(id),
  saveTransaction,
  deleteTransaction: id => storageFunctions.deleteTransaction(id),
  restoreDeletedTransaction: item => storageFunctions.restoreDeletedTransaction(item),
  refreshState,
  confirm: message => window.confirm(message),
  now: () => new Date().toISOString(),
  createId: () => "local-" + crypto.randomUUID()
});
function localDateString(date = new Date()) {
  return domainFunctions.localDateString(date);
}
function transactionDateKey(value) {
  return domainFunctions.transactionDateKey(value);
}
function formatDateHeading(key) {
  if (!key) return "Date unavailable";
  const date = new Date(key + "T12:00:00");
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return escapeHTML(date.toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" }));
}
function matchesDateRange(value, start = "", end = "") {
  return domainFunctions.matchesDateRange(value, start, end);
}
function formatMoney(value) {
  return domainFunctions.formatMoney(value);
}
function signedMoney(value) {
  return domainFunctions.signedMoney(value);
}
function escapeHTML(value) {
  return domainFunctions.escapeHTML(value);
}
function getAccountComposition(records) {
  if (Array.isArray(records)) return domainFunctions.getAccountComposition(records, DENOMINATIONS);
  return Object.fromEntries(accountSummaries.map(summary => {
    const counts = Array.from({ length: 9 }, (_, index) => numeric(summary.counts?.[index]));
    const cash = counts.reduce((sum, count, index) => sum + count * DENOMINATIONS[index], 0);
    const digital = numeric(summary.digitalCents) / 100;
    return [summary.account, { counts, cash, digital, total: cash + digital, transactionCount: summary.transactionCount }];
  }));
}
function getTotalComposition(records) {
  if (Array.isArray(records)) return domainFunctions.getTotalComposition(records, DENOMINATIONS);
  const accounts = Object.values(getAccountComposition());
  const counts = DENOMINATIONS.map((_, index) => accounts.reduce((sum, account) => sum + account.counts[index], 0));
  const cash = accounts.reduce((sum, account) => sum + account.cash, 0);
  const digital = accounts.reduce((sum, account) => sum + account.digital, 0);
  return { counts, cash, digital, total: cash + digital };
}
function getRecentDescriptions(records, limit = 8) {
  return domainFunctions.getRecentDescriptions(Array.isArray(records) ? records : recentTransactions, limit);
}
function renderDescriptionSuggestions() {
  $("descriptionSuggestions").innerHTML = viewFunctions.renderDescriptionSuggestions(getRecentDescriptions(), escapeHTML);
}
function getBalances() {
  return Object.fromEntries(Object.entries(getAccountComposition()).map(([name, account]) => [name, account.total]));
}
function calculateCashReconciliation(expectedCounts, countedCounts) {
  return domainFunctions.calculateCashReconciliation(expectedCounts, countedCounts, DENOMINATIONS);
}
function reconciliationDependencies() {
  return { denominations: DENOMINATIONS, getAccountComposition, escapeHTML, formatMoney, toast };
}
function refreshReconcileResult() {
  reconciliationControllerFunctions.refresh(reconciliationDependencies());
}
function openCashReconciliation(preselectedAccount = "") {
  reconciliationControllerFunctions.open(preselectedAccount, reconciliationDependencies());
}
function renderAccountDetail(name, account) {
  return viewFunctions.renderAccountDetail(name, account, { escapeHTML, formatMoney });
}
function renderAccountCard(name, amount) {
  return viewFunctions.renderAccountCard(name, amount, { escapeHTML, formatMoney });
}
function renderPartitionActivity(item, accountName) {
  return viewFunctions.renderPartitionActivity(item, accountName, {
    denominations: DENOMINATIONS, escapeHTML, signedMoney, entryAmount, numeric
  });
}
function renderPartitionDetail() {
  const account = selectedPartition ? getAccountComposition()[selectedPartition] || null : null;
  const model = viewFunctions.buildPartitionDetailView(selectedPartition, account, partitionTransactions, {
    denominations: DENOMINATIONS,
    formatMoney,
    renderPartitionActivity
  });
  $('partitionDetailName').textContent = model.name;
  $('partitionDetailBalance').textContent = model.balance;
  $('partitionCashBalance').textContent = model.cashBalance;
  $('partitionDigitalBalance').textContent = model.digitalBalance;
  $('partitionDenominations').innerHTML = model.denominationsHTML;
  $('partitionActivity').innerHTML = model.activityHTML;
  $('partitionSeeAll').hidden = model.seeAllHidden;
}
function renderTransaction(item, actions = false) {
  return viewFunctions.renderTransaction(item, actions, {
    denominations: DENOMINATIONS, escapeHTML, signedMoney, entryAmount,
    transactionNet, inferMovementMode
  });
}
function render() {
  const model = viewFunctions.buildDashboardViewModel(
    getAccountComposition(),
    getTotalComposition(),
    recentTransactions,
    selectedAccount,
    { escapeHTML, formatMoney, renderAccountCard, renderAccountDetail, renderTransaction },
    totalTransactionCount
  );
  selectedAccount = model.selectedAccount;
  $("totalBalance").textContent = model.totalBalance;
  $("totalCashBalance").textContent = model.totalCashBalance;
  $("totalDigitalBalance").textContent = model.totalDigitalBalance;
  $("accountCount").textContent = model.accountCount;
  $("transactionCount").textContent = model.transactionCount;
  $("accountGrid").innerHTML = model.accountGridHTML;
  $("accountNameList").innerHTML = model.accountNameListHTML;
  $("allAccounts").innerHTML = model.allAccountsHTML;
  renderPartitionDetail();
  renderDescriptionSuggestions();
  $("recentTransactions").innerHTML = model.recentTransactionsHTML;
  updateAccountOptions(model.accountNames);
}
async function refreshState() {
  const [summaries, recent, count, partitionRecent] = await Promise.all([
    storageFunctions.getAccountSummaries(),
    storageFunctions.getRecentTransactions(50),
    storageFunctions.getTransactionCount(),
    selectedPartition ? storageFunctions.getRecentTransactionsByAccount(selectedPartition, 20) : Promise.resolve([])
  ]);
  accountSummaries = summaries;
  recentTransactions = sortTransactions(recent);
  totalTransactionCount = count;
  partitionTransactions = sortTransactions(partitionRecent);
  transactions = recentTransactions.slice();
  render();
  await renderLedger();
}
async function renderLedger() {
  const revision = ++ledgerRenderRevision;
  const query = $("searchInput").value.trim().toLowerCase();
  const startLabel = $("dateFromFilter").value;
  const endLabel = $("dateToFilter").value;
  const account = selectedAccount === "all" ? undefined : selectedAccount;
  const dateBounded = Boolean(startLabel || endLabel);
  const start = startLabel ? transactionDateKey(startLabel) : "";
  const end = endLabel ? transactionDateKey(endLabel) : "\uffff";
  const more = $("loadMoreTransactions");
  if (start && endLabel && end < start) {
    transactions = [];
    $("ledgerSummary").textContent = "Invalid date range";
    $("ledgerTransactions").innerHTML = '<div class="empty-state">Start date must be on or before end date.</div>';
    if (more) more.hidden = true;
    return;
  }
  let result;
  if (dateBounded && query) {
    result = await storageFunctions.searchTransactions(query, ledgerLimit, account, start, end);
  } else if (dateBounded) {
    result = await storageFunctions.getTransactionsByDateRange(start, end, account, ledgerLimit);
  } else if (query) {
    result = await storageFunctions.searchTransactions(query, ledgerLimit, account);
  } else if (account) {
    result = {
      records: await storageFunctions.getRecentTransactionsByAccount(account, ledgerLimit),
      total: getAccountComposition()[account]?.transactionCount || 0
    };
  } else {
    result = { records: await storageFunctions.getRecentTransactions(ledgerLimit), total: totalTransactionCount };
  }
  if (revision !== ledgerRenderRevision) return;
  transactions = sortTransactions(result.records);
  const model = viewFunctions.buildLedgerView(
    transactions,
    query,
    startLabel,
    endLabel,
    selectedAccount,
    transactions.length,
    { matchesDateRange, renderTransaction, transactionDateKey, formatDateHeading }
  );
  $("ledgerSummary").textContent =
    Math.min(transactions.length, result.total).toLocaleString() + " of " + result.total.toLocaleString() + " transactions shown";
  $("ledgerTransactions").innerHTML = model.html;
  if (more) {
    more.hidden = transactions.length >= result.total;
    more.textContent = "Load more (" + Math.max(0, result.total - transactions.length).toLocaleString() + " remaining)";
  }
}
function setHistoryRange(start, end, month, activePeriod, shouldRender = true) {
  $("dateFromFilter").value = start;
  $("dateToFilter").value = end;
  $("historyMonth").value = month || "";
  document.querySelectorAll("[data-history-period]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.historyPeriod === activePeriod));
  });
  ledgerLimit = 50;
  if (shouldRender) renderLedger();
}
function applyHistoryPeriod(period, shouldRender = true) {
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  let start = new Date(today);
  let end = new Date(today);
  if (period === "week") {
    const mondayOffset = (today.getDay() + 6) % 7;
    start.setDate(today.getDate() - mondayOffset);
    end.setDate(start.getDate() + 6);
  } else if (period === "month") {
    start = new Date(today.getFullYear(), today.getMonth(), 1, 12);
    end = new Date(today.getFullYear(), today.getMonth() + 1, 0, 12);
  }
  const startValue = localDateString(start);
  const endValue = localDateString(end);
  setHistoryRange(startValue, endValue, period === "month" ? startValue.slice(0, 7) : "", period, shouldRender);
}
function applyHistoryMonth(value) {
  if (!/^\d{4}-\d{2}$/.test(value)) return;
  const [year, month] = value.split("-").map(Number);
  const start = new Date(year, month - 1, 1, 12);
  const end = new Date(year, month, 0, 12);
  setHistoryRange(localDateString(start), localDateString(end), value, null);
}
function shiftHistoryMonth(offset) {
  const selected = $("historyMonth").value || localDateString().slice(0, 7);
  const [year, month] = selected.split("-").map(Number);
  const date = new Date(year, month - 1 + offset, 1, 12);
  applyHistoryMonth(date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0"));
}
function syncHistoryNavigationFromCustomRange() {
  const start = $("dateFromFilter").value;
  const end = $("dateToFilter").value;
  const month = start && end && start.slice(0, 7) === end.slice(0, 7) ? start.slice(0, 7) : "";
  $("historyMonth").value = month;
  document.querySelectorAll("[data-history-period]").forEach(button => button.setAttribute("aria-pressed", "false"));
}
function updateAccountOptions(names) {
  const filter = $("accountFilters");
  const current = selectedAccount;
  filter.innerHTML = viewFunctions.renderAccountFilters(names, current, escapeHTML);
  filter.querySelectorAll("[data-account]").forEach(button => button.addEventListener("click", () => {
    selectedAccount = button.dataset.account;
    renderLedger();
    updateAccountOptions(names);
  }));
}
async function openPartitionDetail(name) {
  if (!Object.prototype.hasOwnProperty.call(getAccountComposition(), name)) return;
  selectedPartition = name;
  partitionTransactions = sortTransactions(await storageFunctions.getRecentTransactionsByAccount(name, 20));
  renderPartitionDetail();
  showScreen("partitionDetailScreen");
}
function showScreen(screenId) {
  uiControllerFunctions.showScreen(screenId, localDateString);
}
function toast(message, action = null) {
  uiControllerFunctions.toast(message, action);
}
let activeMovementIndexes = { movementRows: 0, editMovementRows: 0 };
function renderMovementTabs(containerId) {
  const rows = $(containerId);
  const tabs = $(containerId === "editMovementRows" ? "editMovementTabs" : "movementTabs");
  const cards = [...rows.querySelectorAll(".movement-card")];
  const selected = Math.max(0, Math.min(activeMovementIndexes[containerId] || 0, cards.length - 1));
  activeMovementIndexes[containerId] = selected;
  cards.forEach((card, index) => {
    const name = card.querySelector(".account-input").value.trim() || "Partition " + (index + 1);
    card.hidden = index !== selected;
    card.setAttribute("aria-label", name + " composition");
  });
  tabs.innerHTML = '<button type="button" class="movement-tab-add" aria-label="Add partition">＋</button>' + cards.map((card, index) => {
    const name = card.querySelector(".account-input").value.trim() || "Partition " + (index + 1);
    const amount = card.querySelector(".movement-value").textContent;
    return '<button type="button" class="movement-tab" aria-pressed="' + (index === selected) + '" data-movement-index="' + index + '"><span>' + escapeHTML(name) + '</span><small>' + escapeHTML(amount) + '</small></button>';
  }).join("");
  tabs.querySelector(".movement-tab-add").addEventListener("click", () => addMovementRow("", containerId));
  tabs.querySelectorAll("[data-movement-index]").forEach(button => button.addEventListener("click", () => {
    activeMovementIndexes[containerId] = Number(button.dataset.movementIndex);
    renderMovementTabs(containerId);
  }));
}
function movementTemplate(account = "") {
  return viewFunctions.renderMovementTemplate(account, { denominations: DENOMINATIONS, escapeHTML });
}
function addMovementRow(account, containerId = "movementRows") {
  activeMovementIndexes[containerId] = $(containerId).querySelectorAll(".movement-card").length;
  return movementFormFunctions.addMovementRow($(containerId), account, {
    denominations: DENOMINATIONS, numeric, entryAmount, formatMoney,
    createTemplateContainer: () => document.createElement("div"),
    renderTemplate: movementTemplate,
    updateTotals: () => updateEntryTotal(containerId)
  });
}
function inferMovementMode(entry) {
  return domainFunctions.inferMovementMode(entry);
}
function readMovement(card) {
  return movementFormFunctions.readMovement(card, {
    denominations: DENOMINATIONS, numeric, entryAmount
  });
}
function updateEntryTotal(containerId = "movementRows") {
  movementFormFunctions.updateMovementTotals(
    $(containerId),
    $(containerId === "editMovementRows" ? "editEntryNet" : "entryNet"),
    { denominations: DENOMINATIONS, numeric, entryAmount, formatMoney }
  );
  renderMovementTabs(containerId);
}
function validateTransactionRecord(item) {
  return domainFunctions.validateTransactionRecord(item, DENOMINATIONS);
}
function mergeEditedTransaction(current, description, date, entries) {
  return domainFunctions.mergeEditedTransaction(current, description, date, entries, DENOMINATIONS);
}
function createTransactionRecord(id, date, description, entries, createdAt) {
  return domainFunctions.createTransactionRecord(id, date, description, entries, createdAt, DENOMINATIONS);
}
async function openTransactionEditor(id) {
  const item = await transactionController.getTransaction(id);
  if (!item) return;
  editingTransactionId = id;
  $("editDescription").value = item.description;
  $("editDate").value = item.date;
  $("editMovementRows").innerHTML = "";
  $("editMovementTabs").innerHTML = "";
  activeMovementIndexes.editMovementRows = 0;
  item.entries.forEach(entry => {
    const card = addMovementRow(entry.account, "editMovementRows");
    card.querySelector(".digital-input").value = entry.digital;
    DENOMINATIONS.forEach((value, index) => {
      card.querySelector('[data-denom="' + value + '"]').value = entry.counts[index];
    });
  });
  activeMovementIndexes.editMovementRows = 0;
  updateEntryTotal("editMovementRows");
  $("editError").textContent = "";
  $("editDialog").showModal();
}
async function saveTransactionEdit(event) {
  event.preventDefault();
  try {
    const entries = [...$("editMovementRows").querySelectorAll(".movement-card")].map(readMovement);
    const updated = await transactionController.editTransaction(
      editingTransactionId,
      $("editDescription").value,
      $("editDate").value,
      entries
    );
    if (!updated) return;
    $("editDialog").close();
    editingTransactionId = null;
    toast("Transaction updated");
  } catch (error) {
    $("editError").textContent = error.message;
  }
}
async function deleteTransaction(id) {
  const item = await transactionController.deleteTransaction(id);
  if (!item) return;
  toast("Transaction deleted", {
    label: "Undo",
    run: async () => {
      await transactionController.restoreDeletedTransaction(item);
      toast("Transaction restored");
    }
  });
}
function buildDigitalTransfer(source, destination, amount) {
  return domainFunctions.buildDigitalTransfer(source, destination, amount, DENOMINATIONS);
}
function applyGuidedTransfer() {
  const error = $("transferError");
  error.textContent = "";
  try {
    const current = [...$("movementRows").querySelectorAll(".movement-card")].map(readMovement);
    const entries = transactionController.prepareGuidedTransfer(
      $("transferSource").value,
      $("transferDestination").value,
      $("transferAmount").value,
      current
    );
    if (!entries) return;
    $("movementRows").innerHTML = "";
    $("movementTabs").innerHTML = "";
    activeMovementIndexes.movementRows = 0;
    entries.forEach(entry => {
      const card = addMovementRow(entry.account);
      card.querySelector(".digital-input").value = String(entry.digital);
      updateEntryTotal();
    });
    activeMovementIndexes.movementRows = 0;
    updateEntryTotal();
    if (!$("descriptionInput").value.trim()) $("descriptionInput").value = "Transfer: " + entries[0].account + " → " + entries[1].account;
    $("guidedTransferPanel").hidden = true;
    $("guidedTransferButton").setAttribute("aria-expanded", "false");
    toast("Balanced transfer movements added");
  } catch (failure) {
    error.textContent = failure.message;
  }
}
async function submitTransaction(event) {
  event.preventDefault();
  try {
    await transactionController.createTransaction({
      date: $("dateInput").value,
      description: $("descriptionInput").value,
      movements: [...$("movementRows").querySelectorAll(".movement-card")].map(readMovement)
    });
    $("transactionForm").reset();
    $("movementRows").innerHTML = "";
    addMovementRow(recentTransactions.at(-1)?.entries?.[0]?.account || "");
    $("dateInput").value = localDateString();
    $("formError").textContent = "";
    showScreen("dashboardScreen");
    toast("Transaction saved on this device");
  } catch (error) {
    $("formError").textContent = "Could not save this transaction: " + error.message;
  }
}


function initializeTemporaryHistoryMigration() {
  if (new URLSearchParams(location.search).get("one-time-history-migration") !== "1") return;
  showScreen("historyMigrationScreen");
  const picker = $("historyMigrationFile"), preview = $("historyMigrationPreview");
  const error = $("historyMigrationError"), importButton = $("historyMigrationImport");
  const setError = message => { error.textContent = message; };
  importButton.disabled = true;
  picker.addEventListener("change", async () => {
    pendingFormulaHistoryImport = null; importButton.disabled = true; preview.textContent = ""; setError("");
    try {
      const file = picker.files && picker.files[0]; if (!file) return;
      if (file.size > 5 * 1024 * 1024) throw new Error("The selected TSV is larger than the 5 MB safety limit.");
      const parsed = parseFormulaHistoryTSV(await file.text());
      const expected = {
        transactionCount:1444, movementCount:1991, accountCount:33, dateStarts:225,
        firstDate:"2026-01-04", lastDate:"2026-10-15", zeroValueMovements:5,
        blankPartitionMovements:19, amountChecks:1971, netAmountChecks:1423,
        summaryBalanceCount:10, summaryBalancesMatch:true
      };
      for (const [key, value] of Object.entries(expected)) {
        if (parsed.stats[key] !== value) throw new Error("The source reconciliation check failed (" + key + "). Nothing was imported.");
      }
      const normalized = parsed.transactions.map(item => domainFunctions.validateTransactionRecord(item, DENOMINATIONS));
      const [existing, beforeCount, marker, beforeSummary] = await Promise.all([
        storageFunctions.getAllTransactions(), storageFunctions.getTransactionCount(),
        storageFunctions.getMeta("legacyImportComplete"), storageFunctions.getAccountSummaries()
      ]);
      if (beforeCount !== existing.length) throw new Error("The wallet transaction counter does not match its records.");
      if (marker) throw new Error("A historical import marker already exists. This one-time migration cannot be repeated.");
      if (existing.some(item => !transactionDateKey(item.date))) throw new Error("Existing wallet records include dates that cannot be safely checked. No data was changed.");
      const overlap = existing.filter(item => transactionDateKey(item.date) <= "2026-10-15");
      if (overlap.length) throw new Error(overlap.length + " existing wallet transactions overlap the imported history period. Reconcile them first; nothing was imported.");
      const ids = new Set(existing.map(item => item.id));
      if (normalized.some(item => ids.has(item.id))) throw new Error("An imported transaction ID already exists. Nothing was imported.");
      pendingFormulaHistoryImport = { normalized, beforeCount, beforeSummary, existingCount:existing.length, existingIds:new Set(existing.map(item => item.id)) };
      preview.textContent = "Verified source: 1,444 transactions; 1,991 movements across 33 partitions; 4 Jan–15 Oct 2026. Five zero-net cash-composition movements and 19 blank-partition fallbacks are preserved. 1,971 source amount checks and 1,423 transaction-net checks passed; all 10 nonzero ending balances match. This wallet currently contains " + existing.length + " transactions, all outside the imported date range.";
      importButton.disabled = false;
    } catch (failure) { setError(failure && failure.message ? failure.message : String(failure)); }
  });
  importButton.addEventListener("click", async () => {
    const pending = pendingFormulaHistoryImport; if (!pending || importButton.disabled) return;
    importButton.disabled = true; let committed = false;
    try {
      const [currentRecords, currentCount, marker] = await Promise.all([
        storageFunctions.getAllTransactions(), storageFunctions.getTransactionCount(), storageFunctions.getMeta("legacyImportComplete")
      ]);
      if (marker || currentCount !== pending.beforeCount || currentRecords.length !== pending.existingCount || currentRecords.some(item => !pending.existingIds.has(item.id))) throw new Error("The wallet changed after preflight. Re-select the file and validate it again.");
      if (!window.confirm("Import the verified 2026 history into this device's wallet?\n\n1,444 transactions and 1,991 movements will be added. Existing records will not be overwritten. This operation cannot be repeated.")) {
        importButton.disabled = false; return;
      }
      await storageFunctions.commitLegacyImport(pending.normalized, {
        importedAt:new Date().toISOString(), count:pending.normalized.length,
        source:"Owner-directed one-time Google Sheets formula TSV migration"
      });
      committed = true;
      const [afterCount, afterRecords, actualSummaries, hasHistory, importMarker] = await Promise.all([
        storageFunctions.getTransactionCount(), storageFunctions.getAllTransactions(),
        storageFunctions.getAccountSummaries(), storageFunctions.getMeta("hasHistoricalData"),
        storageFunctions.getMeta("legacyImportComplete")
      ]);
      const afterIds = new Set(afterRecords.map(item => item.id));
      const afterById = new Map(afterRecords.map(item => [item.id, item]));
      if (afterCount !== pending.beforeCount + pending.normalized.length || afterRecords.length !== afterCount ||
          afterIds.size !== afterRecords.length ||
          [...pending.existingIds].some(id => !afterIds.has(id))) throw new Error("The import committed, but record-count or existing-record preservation verification failed.");
      for (const expected of pending.normalized) {
        const actual = afterById.get(expected.id);
        if (!actual || actual.date !== expected.date || actual.description !== expected.description ||
            actual.imported !== true || actual.sourceRow !== expected.sourceRow ||
            actual.entries.length !== expected.entries.length ||
            expected.entries.some((entry, index) => {
              const stored = actual.entries[index];
              return !stored || stored.account !== entry.account || stored.digital !== entry.digital ||
                stored.amount !== entry.amount || stored.counts.length !== entry.counts.length ||
                stored.counts.some((count, countIndex) => count !== entry.counts[countIndex]);
            })) throw new Error("The import committed, but an imported transaction failed content verification.");
      }
      const expectedSummaries = new Map(pending.beforeSummary.map(item => [item.account, {
        account:item.account, counts:[...item.counts], digitalCents:item.digitalCents, transactionCount:item.transactionCount
      }]));
      for (const transaction of pending.normalized) {
        const seen = new Set();
        for (const entry of transaction.entries) {
          let summary = expectedSummaries.get(entry.account);
          if (!summary) { summary = { account:entry.account, counts:Array(9).fill(0), digitalCents:0, transactionCount:0 }; expectedSummaries.set(entry.account, summary); }
          entry.counts.forEach((count, index) => { summary.counts[index] += count; });
          summary.digitalCents += Math.round(entry.digital * 100);
          if (!seen.has(entry.account)) { summary.transactionCount++; seen.add(entry.account); }
        }
      }
      const actualMap = new Map(actualSummaries.map(item => [item.account, item]));
      if (actualMap.size !== expectedSummaries.size) throw new Error("The import committed, but account-summary count verification failed.");
      for (const [account, expectedSummary] of expectedSummaries) {
        const actual = actualMap.get(account);
        if (!actual || actual.digitalCents !== expectedSummary.digitalCents ||
            actual.transactionCount !== expectedSummary.transactionCount ||
            actual.counts.some((count, index) => count !== expectedSummary.counts[index])) {
          throw new Error("The import committed, but an account summary failed verification.");
        }
      }
      if (!hasHistory || !importMarker) throw new Error("The import committed, but completion metadata failed verification.");
      const cleanUrl = new URL(location.href); cleanUrl.searchParams.delete("one-time-history-migration");
      history.replaceState(null, "", cleanUrl);
      window.alert("History migration completed and verified. The app will reload to display the imported balances.");
      location.reload();
    } catch (failure) {
      setError((committed ? "The import committed, but post-commit verification needs attention. Do not run the migration again. " : "No data was changed. ") + (failure && failure.message ? failure.message : String(failure)));
      if (!committed) importButton.disabled = false;
    }
  });
}

async function init() {
  try {
    await storageFunctions.openDatabase(transactionDateKey);
    void storageFunctions.requestPersistentStorage().then(status => {
      const label = $("storageStatus");
      const pill = $("storageStatusPill");
      if (!label || !pill) return;
      label.textContent = "Stored on this device";
      pill.setAttribute("aria-label", status.persisted
        ? "On-device storage protected"
        : "On-device storage may be cleared");
      pill.title = status.persisted
        ? "The browser granted persistent storage. Clearing site data, removing the browser profile, resetting the browser, or losing the device can still erase this wallet."
        : "The browser did not grant persistent storage, or this feature is unavailable. The wallet remains stored locally, but browser storage may be cleared automatically. Clearing site data, removing the browser profile, resetting the browser, or losing the device can also erase it.";
    });
    applyHistoryPeriod("month", false);
    await refreshState();
    addMovementRow(recentTransactions.at(-1)?.entries?.[0]?.account || "");
    $("dateInput").value = localDateString();
    document.querySelectorAll("[data-screen]").forEach(button => button.addEventListener("click", () => showScreen(button.dataset.screen)));
    $("searchInput").addEventListener("input", () => { ledgerLimit = 50; renderLedger(); });
    ["dateFromFilter", "dateToFilter"].forEach(id => $(id).addEventListener("change", () => {
      syncHistoryNavigationFromCustomRange();
      ledgerLimit = 50;
      renderLedger();
    }));
    document.querySelectorAll("[data-history-period]").forEach(button => button.addEventListener("click", () => applyHistoryPeriod(button.dataset.historyPeriod)));
    $("historyMonth").addEventListener("change", event => applyHistoryMonth(event.target.value));
    $("previousHistoryMonth").addEventListener("click", () => shiftHistoryMonth(-1));
    $("nextHistoryMonth").addEventListener("click", () => shiftHistoryMonth(1));
    $("clearDateFilters").addEventListener("click", () => {
      setHistoryRange("", "", "", null);
    });
    $("loadMoreTransactions").addEventListener("click", () => { ledgerLimit += 50; renderLedger(); });
    $("reconcileButton").addEventListener("click", () => openCashReconciliation());
    $("backToPartitions").addEventListener("click", () => showScreen("accountsScreen"));
    $("partitionReconcileButton").addEventListener("click", () => openCashReconciliation(selectedPartition));
    $("partitionSeeAll").addEventListener("click", async () => {
      if (!selectedPartition) return;
      selectedAccount = selectedPartition;
      $("searchInput").value = "";
      ledgerLimit = 50;
      const names = Object.keys(getAccountComposition()).sort((a, b) => a.localeCompare(b));
      await renderLedger();
      updateAccountOptions(names);
      showScreen("ledgerScreen");
    });
    ["accountGrid", "allAccounts"].forEach(id => $(id).addEventListener("click", event => {
      const button = event.target.closest("[data-open-partition]");
      if (button) openPartitionDetail(button.dataset.openPartition);
    }));
    $("reconcileAccount").addEventListener("change", refreshReconcileResult);
    $("reconcileDenominations").addEventListener("input", refreshReconcileResult);
    $("closeReconcile").addEventListener("click", () => $("reconcileDialog").close());
    $("guidedTransferButton").addEventListener("click", () => {
      const panel = $("guidedTransferPanel");
      panel.hidden = !panel.hidden;
      $("guidedTransferButton").setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) {
        $("transferSource").value ||= recentTransactions.at(-1)?.entries?.[0]?.account || "";
        $("transferSource").focus();
      }
    });
    $("applyTransferButton").addEventListener("click", applyGuidedTransfer);
    $("transactionForm").addEventListener("submit", submitTransaction);
    $("ledgerTransactions").addEventListener("click", async event => {
      const edit = event.target.closest("[data-edit]");
      const remove = event.target.closest("[data-delete]");
      if (edit) await openTransactionEditor(edit.dataset.edit);
      if (remove) {
        try { await deleteTransaction(remove.dataset.delete); }
        catch (error) { alert("Delete failed: " + error.message); }
      }
    });
    $("editForm").addEventListener("submit", saveTransactionEdit);
    $("cancelEdit").addEventListener("click", () => $("editDialog").close());
    initializeTemporaryHistoryMigration();
  } catch (error) {
    $("accountGrid").innerHTML = '<div class="empty-state">Unable to load your tracker: ' + escapeHTML(error.message) + '</div>';
    $("totalBalance").textContent = "Unavailable";
    console.error(error);
  }
}
function configureServiceWorkerUpdates() {
  const isLocalDevelopment = location.hostname === "localhost";
  if (!("serviceWorker" in navigator) || !location.protocol.startsWith("http") || isLocalDevelopment) return;

  const wasControlledAtStartup = Boolean(navigator.serviceWorker.controller);
  const notice = document.getElementById("appUpdateNotice");
  const reloadButton = document.getElementById("reloadAppButton");
  if (reloadButton) reloadButton.addEventListener("click", () => window.location.reload());

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (wasControlledAtStartup && notice) notice.hidden = false;
  });

  navigator.serviceWorker.register("./service-worker.js").then(registration => {
    const checkForUpdates = () => {
      if (document.visibilityState !== "visible") return;
      registration.update().catch(() => {});
    };
    document.addEventListener("visibilitychange", checkForUpdates);
    checkForUpdates();
  }).catch(() => {});
}
if (typeof module !== "undefined" && module.exports) module.exports = { sortTransactions, moneyNumber, numeric, validateTransactionRecord, mergeEditedTransaction, createTransactionRecord, entryAmount, transactionNet, parseLegacyTSV, parseFormulaHistoryTSV, localDateString, formatMoney, signedMoney, escapeHTML, getAccountComposition, getTotalComposition, getRecentDescriptions, transactionDateKey, matchesDateRange, buildDigitalTransfer, calculateCashReconciliation, inferMovementMode };
if (typeof document !== "undefined") {
  configureServiceWorkerUpdates();
  init();
}