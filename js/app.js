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
if (typeof module !== "undefined" && module.exports) require("./backup-controller.js");
if (typeof module !== "undefined" && module.exports) require("./transaction-controller.js");
const transactionControllerFunctions = globalThis.WalletTransactionController;
const backupControllerFunctions = globalThis.WalletBackupController;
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
function entryAmount(entry) {
  return domainFunctions.entryAmount(entry, DENOMINATIONS);
}
function transactionNet(item) {
  return domainFunctions.transactionNet(item, DENOMINATIONS);
}
const backupController = backupControllerFunctions.create({
  getTransactions: () => transactions,
  getAllTransactions,
  getTransactionsByIds: ids => storageFunctions.getTransactionsByIds(ids),
  getTransactionCount: () => storageFunctions.getTransactionCount(),
  getMeta,
  validateBackup,
  encodeBackup: async (records, exportedAt) => {
    const payload = JSON.stringify(domainFunctions.createBackupV2(records, exportedAt, DENOMINATIONS));
    if (typeof CompressionStream !== "undefined") {
      try {
        const stream = new Blob([payload]).stream().pipeThrough(new CompressionStream("gzip"));
        const compressed = await new Response(stream).blob();
        return { blob: new Blob([compressed], { type: "application/gzip" }), filename: "wallet-money-tracker-backup.wmt.gz" };
      } catch {
        // A browser may expose the API without supporting gzip; compact JSON remains portable.
      }
    }
    return { blob: new Blob([payload], { type: "application/json" }), filename: "wallet-money-tracker-backup.wmt.json" };
  },
  decodeBackupFile: async file => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text;
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      if (typeof DecompressionStream === "undefined") throw new Error("This device cannot decompress this backup. Open it in a browser with gzip support.");
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
      text = await new Response(stream).text();
    } else {
      text = new TextDecoder().decode(bytes);
    }
    return JSON.parse(text);
  },
  planBackupRestore,
  commitBackupRestore: (items, importComplete, hasHistoricalData, restoredCount) => storageFunctions.commitBackupRestore(items, importComplete, hasHistoricalData, restoredCount),
  setTransactions: items => { transactions = items; },
  sortTransactions,
  refreshState,
  render,
  toast,
  confirm: message => window.confirm(message),
  now: () => new Date().toISOString(),
  createBlob: (parts, options) => new Blob(parts, options),
  createObjectURL: blob => URL.createObjectURL(blob),
  createAnchor: () => document.createElement("a"),
  appendAnchor: anchor => document.body.appendChild(anchor),
  schedule: (callback, delay) => setTimeout(callback, delay),
  revokeObjectURL: url => URL.revokeObjectURL(url)
});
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
async function exportBackup() {
  try { await backupController.exportBackup(); }
  catch (error) { alert("Backup export failed: " + error.message); }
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
function validateBackup(data) {
  return domainFunctions.validateBackup(data, DENOMINATIONS);
}
function createBackupV2(records, exportedAt) {
  return domainFunctions.createBackupV2(records, exportedAt, DENOMINATIONS);
}
function stableSerialize(value) {
  return domainFunctions.stableSerialize(value);
}
function planBackupRestore(existing, incoming) {
  return domainFunctions.planBackupRestore(existing, incoming);
}
async function restoreBackupFile(file) {
  return backupController.restoreBackupFile(file);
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
    $("backupButton").addEventListener("click", exportBackup);
    $("restoreButton").addEventListener("click", () => $("restoreFile").click());
    $("restoreFile").addEventListener("change", async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      try { await restoreBackupFile(file); }
      catch (error) { alert("Restore failed: " + error.message); }
      finally { event.target.value = ""; }
    });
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
if (typeof module !== "undefined" && module.exports) module.exports = { sortTransactions, moneyNumber, numeric, validateBackup, createBackupV2, validateTransactionRecord, mergeEditedTransaction, createTransactionRecord, entryAmount, transactionNet, planBackupRestore, parseLegacyTSV, localDateString, formatMoney, signedMoney, escapeHTML, getAccountComposition, getTotalComposition, getRecentDescriptions, transactionDateKey, matchesDateRange, buildDigitalTransfer, calculateCashReconciliation, inferMovementMode };
if (typeof document !== "undefined") {
  configureServiceWorkerUpdates();
  init();
}