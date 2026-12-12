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
const backupControllerFunctions = globalThis.WalletBackupController;
const DENOMINATIONS = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
const $ = (id) => document.getElementById(id);
let transactions = [];
let selectedAccount = "all";
let ledgerLimit = 50;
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
let needsLegacyImport = false;
const backupController = backupControllerFunctions.create({
  getTransactions: () => transactions,
  getAllTransactions,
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
  setNeedsLegacyImport: value => { needsLegacyImport = value; },
  setTransactions: items => { transactions = items; },
  sortTransactions,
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
async function importLegacyIfNeeded() {
  needsLegacyImport = !(await getMeta("legacyImportComplete"));
}
async function importLegacyFile(file) {
  if (!file) return;
  const legacyText = await file.text();
  const parsed = parseLegacyTSV(legacyText);
  if (!parsed.length) throw new Error("No transaction rows could be read from that file.");
  const existing = await getAllTransactions();
  const plan = planBackupRestore(existing, parsed);
  const importedAt = new Date().toISOString();
  await storageFunctions.commitLegacyImport(plan.toAdd, {
    importedAt,
    count: parsed.length,
    source: file.name || "local spreadsheet export"
  });
  needsLegacyImport = false;
  transactions = sortTransactions(await getAllTransactions());
  render();
  const added = plan.toAdd.length;
  toast(added.toLocaleString() + " historical transactions imported; " + plan.skipped.toLocaleString() + " matching records skipped");
}
function localDateString(date = new Date()) {
  return domainFunctions.localDateString(date);
}
function transactionDateKey(value) {
  return domainFunctions.transactionDateKey(value);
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
function getAccountComposition(records = transactions) {
  return domainFunctions.getAccountComposition(records, DENOMINATIONS);
}
function getTotalComposition(records = transactions) {
  return domainFunctions.getTotalComposition(records, DENOMINATIONS);
}
function getRecentDescriptions(records = transactions, limit = 8) {
  return domainFunctions.getRecentDescriptions(records, limit);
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
  const model = viewFunctions.buildPartitionDetailView(selectedPartition, account, transactions, {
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
  $("legacyImportPanel").hidden = !needsLegacyImport;
  const model = viewFunctions.buildDashboardViewModel(
    getAccountComposition(),
    getTotalComposition(),
    transactions,
    selectedAccount,
    { escapeHTML, formatMoney, renderAccountCard, renderAccountDetail, renderTransaction }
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
  renderLedger();
  updateAccountOptions(model.accountNames);
}
function renderLedger() {
  const model = viewFunctions.buildLedgerView(
    transactions,
    $("searchInput").value.trim().toLowerCase(),
    $("dateFromFilter").value,
    $("dateToFilter").value,
    selectedAccount,
    ledgerLimit,
    { matchesDateRange, renderTransaction }
  );
  $("ledgerSummary").textContent = model.summary;
  $("ledgerTransactions").innerHTML = model.html;
  const more = $("loadMoreTransactions");
  if (more) { more.hidden = model.moreHidden; more.textContent = model.moreText; }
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
function openPartitionDetail(name) {
  if (!Object.prototype.hasOwnProperty.call(getAccountComposition(), name)) return;
  selectedPartition = name;
  renderPartitionDetail();
  showScreen("partitionDetailScreen");
}
function showScreen(screenId) {
  uiControllerFunctions.showScreen(screenId, localDateString);
}
function toast(message, action = null) {
  uiControllerFunctions.toast(message, action);
}
function movementTemplate(account = "") {
  return viewFunctions.renderMovementTemplate(account, { denominations: DENOMINATIONS, escapeHTML });
}
function addMovementRow(account, containerId = "movementRows") {
  return movementFormFunctions.addMovementRow($(containerId), account, {
    denominations: DENOMINATIONS, numeric, entryAmount, formatMoney,
    createTemplateContainer: () => document.createElement("div"),
    renderTemplate: movementTemplate,
    updateTotals: () => updateEntryTotal(containerId)
  });
}
function setMovementMode(card, mode) {
  movementFormFunctions.setMovementMode(card, mode);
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

function openTransactionEditor(id) {
  const item = transactions.find(record => record.id === id);
  if (!item) return;
  editingTransactionId = id;
  $("editDescription").value = item.description;
  $("editDate").value = item.date;
  $("editMovementRows").innerHTML = "";
  item.entries.forEach(entry => {
    const card = addMovementRow(entry.account, "editMovementRows");
    card.querySelector(".digital-input").value = entry.digital;
    DENOMINATIONS.forEach((value, index) => {
      card.querySelector('[data-denom="' + value + '"]').value = entry.counts[index];
    });
    setMovementMode(card, inferMovementMode(entry));
  });
  updateEntryTotal("editMovementRows");
  $("editError").textContent = "";
  $("editDialog").showModal();
}
async function saveTransactionEdit(event) {
  event.preventDefault();
  const current = transactions.find(record => record.id === editingTransactionId);
  if (!current) return;
  try {
    const entries = [...$("editMovementRows").querySelectorAll(".movement-card")].map(readMovement);
    const updated = mergeEditedTransaction(current, $("editDescription").value, $("editDate").value, entries);
    await saveTransaction(updated);
    transactions = transactions.map(record => record.id === updated.id ? updated : record);
    $("editDialog").close();
    editingTransactionId = null;
    render();
    toast("Transaction updated");
  } catch (error) {
    $("editError").textContent = error.message;
  }
}
async function restoreDeletedTransaction(item) {
  await storageFunctions.restoreDeletedTransaction(item);
  transactions.push(item);
  transactions = sortTransactions(transactions);
  render();
  toast("Transaction restored");
}
async function deleteTransaction(id) {
  const item = transactions.find(record => record.id === id);
  if (!item || !confirm("Delete “" + item.description + "”? You can undo this for a few seconds.")) return;
  await storageFunctions.deleteTransaction(id);
  transactions = transactions.filter(record => record.id !== id);
  render();
  toast("Transaction deleted", { label: "Undo", run: () => restoreDeletedTransaction(item) });
}

function buildDigitalTransfer(source, destination, amount) {
  return domainFunctions.buildDigitalTransfer(source, destination, amount, DENOMINATIONS);
}
function applyGuidedTransfer() {
  const error = $("transferError");
  error.textContent = "";
  try {
    const entries = buildDigitalTransfer($("transferSource").value, $("transferDestination").value, $("transferAmount").value);
    const current = [...$("movementRows").querySelectorAll(".movement-card")].map(readMovement);
    const hasExistingValues = current.some(entry => entry.account || entry.amount !== 0);
    if (hasExistingValues && !confirm("Replace the current partition movements with this transfer?")) return;
    $("movementRows").innerHTML = "";
    entries.forEach(entry => {
      const card = addMovementRow(entry.account);
      card.querySelector(".digital-input").value = String(entry.digital);
      updateEntryTotal();
    });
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
  const description = $("descriptionInput").value.trim();
  const movements = [...$("movementRows").querySelectorAll(".movement-card")].map(readMovement);
  if (!description) return;
  if (movements.some(entry => !entry.account)) { $("formError").textContent = "Every movement needs a partition name."; return; }
  if (movements.every(entry => entry.amount === 0)) { $("formError").textContent = "Enter a cash denomination or digital amount."; return; }
  try {
    const item = createTransactionRecord("local-" + crypto.randomUUID(), $("dateInput").value, description, movements, new Date().toISOString());
    await saveTransaction(item);
    transactions.push(item);
    $("transactionForm").reset();
    $("movementRows").innerHTML = "";
    addMovementRow(transactions.at(-1)?.entries?.[0]?.account || "");
    $("dateInput").value = localDateString();
    $("formError").textContent = "";
    render();
    showScreen("dashboardScreen");
    toast("Transaction saved on this device");
  } catch (error) {
    $("formError").textContent = "Could not save this transaction: " + error.message;
  }
}
async function init() {
  try {
    await storageFunctions.openDatabase(transactionDateKey);
    await importLegacyIfNeeded();
    transactions = await getAllTransactions();
    transactions = sortTransactions(transactions);
    render();
    addMovementRow(transactions.at(-1)?.entries?.[0]?.account || "");
    $("dateInput").value = localDateString();
    document.querySelectorAll("[data-screen]").forEach(button => button.addEventListener("click", () => showScreen(button.dataset.screen)));
    $("legacyImportButton").addEventListener("click", () => $("legacyImportFile").click());
    $("legacyImportFile").addEventListener("change", async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      try { await importLegacyFile(file); }
      catch (error) { alert("Import failed: " + error.message); }
      finally { event.target.value = ""; }
    });
    $("searchInput").addEventListener("input", () => { ledgerLimit = 50; renderLedger(); });
    ["dateFromFilter", "dateToFilter"].forEach(id => $(id).addEventListener("change", () => { ledgerLimit = 50; renderLedger(); }));
    $("clearDateFilters").addEventListener("click", () => {
      $("dateFromFilter").value = "";
      $("dateToFilter").value = "";
      ledgerLimit = 50;
      renderLedger();
    });
    $("loadMoreTransactions").addEventListener("click", () => { ledgerLimit += 50; renderLedger(); });
    $("reconcileButton").addEventListener("click", () => openCashReconciliation());
    $("backToPartitions").addEventListener("click", () => showScreen("accountsScreen"));
    $("partitionReconcileButton").addEventListener("click", () => openCashReconciliation(selectedPartition));
    $("partitionSeeAll").addEventListener("click", () => {
      if (!selectedPartition) return;
      selectedAccount = selectedPartition;
      $("searchInput").value = "";
      ledgerLimit = 50;
      const names = Object.keys(getAccountComposition()).sort((a, b) => a.localeCompare(b));
      renderLedger();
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
      if (!panel.hidden) $("transferSource").focus();
    });
    $("applyTransferButton").addEventListener("click", applyGuidedTransfer);
    $("addMovementButton").addEventListener("click", () => addMovementRow(""));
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
      if (edit) openTransactionEditor(edit.dataset.edit);
      if (remove) {
        try { await deleteTransaction(remove.dataset.delete); }
        catch (error) { alert("Delete failed: " + error.message); }
      }
    });
    $("editForm").addEventListener("submit", saveTransactionEdit);
    $("addEditMovementButton").addEventListener("click", () => addMovementRow("", "editMovementRows"));
    $("cancelEdit").addEventListener("click", () => $("editDialog").close());
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("./service-worker.js").catch(() => {});
  } catch (error) {
    $("accountGrid").innerHTML = '<div class="empty-state">Unable to load your tracker: ' + escapeHTML(error.message) + '</div>';
    $("totalBalance").textContent = "Unavailable";
    console.error(error);
  }
}
if (typeof module !== "undefined" && module.exports) module.exports = { sortTransactions, moneyNumber, numeric, validateBackup, createBackupV2, validateTransactionRecord, mergeEditedTransaction, createTransactionRecord, entryAmount, transactionNet, planBackupRestore, parseLegacyTSV, localDateString, formatMoney, signedMoney, escapeHTML, getAccountComposition, getTotalComposition, getRecentDescriptions, transactionDateKey, matchesDateRange, buildDigitalTransfer, calculateCashReconciliation, inferMovementMode };
if (typeof document !== "undefined") init();