const APPEARANCE_KEY = "wallet-appearance";
let appearancePreference = "dark";
function applyAppearancePreference(preference) {
  const systemDark = preference === "system" && window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const dark = preference === "dark" || systemDark;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const themeColor = document.querySelector('meta[name="theme-color"]');
  if (themeColor) themeColor.content = dark ? "#000000" : "#f5f7fb";
}
function initAppearancePreference() {
  const select = $("themePreference");
  try {
    const stored = localStorage.getItem(APPEARANCE_KEY);
    appearancePreference = ["system", "dark", "light"].includes(stored) ? stored : "dark";
  } catch {
    appearancePreference = "dark";
  }
  applyAppearancePreference(appearancePreference);
  if (select) {
    select.value = appearancePreference;
    select.addEventListener("change", () => {
      appearancePreference = select.value;
      try { localStorage.setItem(APPEARANCE_KEY, appearancePreference); } catch {}
      applyAppearancePreference(appearancePreference);
    });
  }
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  media?.addEventListener?.("change", () => {
    if (appearancePreference === "system") applyAppearancePreference("system");
  });
}
const domainFunctions = typeof module !== "undefined" && module.exports
  ? require("./domain.js")
  : globalThis.WalletDomain;
const canonicalPartitionKey = domainFunctions.canonicalPartitionKey;
const validatePartitionName = domainFunctions.validatePartitionName;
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
let partitionRegistry = [];
let totalTransactionCount = 0;
let selectedAccount = "all";
let ledgerLimit = 50;
let ledgerRenderRevision = 0;
let editingTransactionId = null;
let selectedPartition = null;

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


function entryAmount(entry) {
  return domainFunctions.entryAmount(entry, DENOMINATIONS);
}
function transactionNet(item) {
  return domainFunctions.transactionNet(item, DENOMINATIONS);
}
function isBalancedTransfer(entries) {
  if (!Array.isArray(entries) || entries.length !== 2) return false;
  const [source, destination] = entries;
  const amount = entry => DENOMINATIONS.reduce((sum, denomination, index) =>
    sum + numeric(entry.counts?.[index]) * denomination, numeric(entry.digital));
  const sourceAmount = amount(source);
  const destinationAmount = amount(destination);
  return Boolean(source.account && destination.account &&
    canonicalPartitionKey(source.account) !== canonicalPartitionKey(destination.account) &&
    sourceAmount < 0 && destinationAmount > 0 &&
    Math.abs(sourceAmount + destinationAmount) < 0.005);
}
function validatePartitionMovements(entries) {
  const registry = new Map(partitionRegistry.map(partition => [partition.account, partition]));
  const transfer = isBalancedTransfer(entries);
  for (const entry of entries) {
    const account = canonicalPartitionKey(entry.account);
    if (!account) throw new Error("Every movement needs a partition name.");
    const partition = registry.get(account);
    if (!partition) throw new Error("Create this partition first.");
    if (!transfer) domainFunctions.validateMovementType(partition.type, entry);
  }
}
function withoutPartitionType(entry) {
  const { partitionType, ...movement } = entry;
  return movement;
}
async function ensurePartitionRegistry(entries) {
  const transfer = isBalancedTransfer(entries);
  const seen = new Set();
  for (const entry of entries) {
    const account = canonicalPartitionKey(entry.account);
    if (!account || seen.has(account)) continue;
    seen.add(account);
    let partition = partitionRegistry.find(item => item.account === account);
    if (!partition) {
      const type = ["physical", "digital", "mixed"].includes(entry.partitionType) ? entry.partitionType : "physical";
      partition = await storageFunctions.createPartition(entry.account, type);
      partitionRegistry = [...partitionRegistry, partition];
    }
    if (!transfer) domainFunctions.validateMovementType(partition.type, entry);
  }
}
const transactionController = transactionControllerFunctions.create({
  createTransactionRecord: (id, date, description, entries, createdAt) => {
    validatePartitionMovements(entries);
    return createTransactionRecord(id, date, description, entries.map(withoutPartitionType), createdAt);
  },
  mergeEditedTransaction: (current, description, date, entries) => {
    validatePartitionMovements(entries);
    return mergeEditedTransaction(current, description, date, entries.map(withoutPartitionType));
  },
  validateTransactionRecord,
  buildTransfer: (source, destination, amount, medium) => buildTransfer(source, destination, amount, medium),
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
  return escapeHTML(new Intl.DateTimeFormat("en", { weekday: "short", month: "short", day: "2-digit" }).format(date));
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
  const registry = new Map(partitionRegistry.map(partition => [partition.account, partition]));
  const composition = new Map(accountSummaries.map(summary => {
    const counts = Array.from({ length: 9 }, (_, index) => numeric(summary.counts?.[index]));
    const cash = counts.reduce((sum, count, index) => sum + count * DENOMINATIONS[index], 0);
    const digital = numeric(summary.digitalCents) / 100;
    const partition = registry.get(summary.account);
    return [summary.account, {
      displayName: summary.displayName || partition?.displayName || summary.account,
      counts, cash, digital, total: cash + digital,
      transactionCount: summary.transactionCount,
      type: partition?.type || "physical",
      isHidden: partition?.isHidden === true
    }];
  }));
  for (const partition of partitionRegistry) {
    if (composition.has(partition.account)) continue;
    composition.set(partition.account, {
      displayName: partition.displayName || partition.account,
      counts: Array(DENOMINATIONS.length).fill(0),
      cash: 0, digital: 0, total: 0, transactionCount: 0,
      type: partition.type, isHidden: partition.isHidden === true
    });
  }
  return Object.fromEntries(composition);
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
function syncReconciliationSections() {
  const detail = getAccountComposition()[$("reconcileAccount").value];
  $("reconcileCashSection").hidden = detail?.type === "digital";
  $("reconcileDigitalSection").hidden = detail?.type === "physical";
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
function renderAccountCard(name, account) {
  return viewFunctions.renderAccountCard(name, account, { escapeHTML, formatMoney });
}
function renderPartitionActivity(item, accountKey) {
  return viewFunctions.renderPartitionActivity(item, accountKey, {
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
  $('partitionTypeBadge').textContent = ({ physical: "Physical", digital: "Digital", mixed: "Mixed" })[account?.type || "physical"] + " partition";
  $('partitionVisibilityLabel').textContent = account?.isHidden ? "Hidden from overview" : "";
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
function renderPartitionManager() {
  const list = $("partitionManagerList");
  if (!list) return;
  const composition = getAccountComposition();
  if (!partitionRegistry.length) {
    list.innerHTML = '<div class="empty-state">No partitions yet. Create one below.</div>';
    return;
  }
  list.innerHTML = partitionRegistry.map(partition => {
    const account = composition[partition.account] || { total: 0, transactionCount: 0 };
    const inactive = Number(account.transactionCount) > 0 && account.counts.every(count => Number(count) === 0) && Number(account.digital) === 0;
    const status = partition.isHidden ? "Hidden" : inactive ? "Inactive / history" : Number(account.transactionCount) > 0 ? "Active" : "Empty";
    const typeOptions = [["physical", "Physical"], ["digital", "Digital"], ["mixed", "Mixed"]]
      .map(([value, label]) => '<option value="' + value + '"' + (partition.type === value ? " selected" : "") + '>' + label + '</option>').join("");
    return '<article class="partition-manager-row"><div class="partition-manager-copy"><strong>' + escapeHTML(partition.displayName) + '</strong><small>' + status + ' · ' + formatMoney(account.total || 0) + '</small></div><label class="partition-manager-type">Type<select data-partition-type="' + escapeHTML(partition.account) + '">' + typeOptions + '</select></label><button type="button" class="text-button partition-visibility-button" data-toggle-partition-hidden="' + escapeHTML(partition.account) + '">' + (partition.isHidden ? "Show" : "Hide") + '</button></article>';
  }).join("");
}
function openPartitionManager() {
  $("partitionManagerError").textContent = "";
  renderPartitionManager();
  $("partitionManagerDialog").showModal();
  $("newPartitionName").focus();
}
async function createManagedPartition() {
  const error = $("partitionManagerError");
  error.textContent = "";
  try {
    await storageFunctions.createPartition($("newPartitionName").value, $("newPartitionType").value);
    $("newPartitionName").value = "";
    await refreshState();
    $("newPartitionName").focus();
    toast("Partition created");
  } catch (failure) {
    error.textContent = failure.name === "ConstraintError"
      ? "A partition with this name already exists."
      : failure.message;
  }
}
async function updateManagedPartitionType(select) {
  const account = select.dataset.partitionType;
  const partition = partitionRegistry.find(item => item.account === account);
  if (!partition) return;
  const previous = partition.type;
  $("partitionManagerError").textContent = "";
  try {
    await storageFunctions.updatePartition(account, { type: select.value });
    await refreshState();
    toast("Partition type updated");
  } catch (failure) {
    select.value = previous;
    $("partitionManagerError").textContent = failure.name === "AbortError" || failure.message === "Partition update was interrupted."
      ? "This type would exclude a non-zero cash or digital balance. Adjust the balance before changing the type."
      : failure.message;
  }
}
async function toggleManagedPartitionVisibility(button) {
  const account = button.dataset.togglePartitionHidden;
  const partition = partitionRegistry.find(item => item.account === account);
  if (!partition) return;
  $("partitionManagerError").textContent = "";
  try {
    await storageFunctions.updatePartition(account, { isHidden: !partition.isHidden });
    await refreshState();
    toast(partition.isHidden ? "Partition shown" : "Partition hidden");
  } catch (failure) {
    $("partitionManagerError").textContent = failure.message;
  }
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
  updateAccountOptions(model.accountFilters);
  if ($("partitionManagerDialog")?.open) renderPartitionManager();
}
async function refreshState() {
  const [summaries, partitions, recent, count, partitionRecent] = await Promise.all([
    storageFunctions.getAccountSummaries(),
    storageFunctions.getPartitions(),
    storageFunctions.getRecentTransactions(50),
    storageFunctions.getTransactionCount(),
    selectedPartition ? storageFunctions.getRecentTransactionsByAccount(selectedPartition, 20) : Promise.resolve([])
  ]);
  accountSummaries = summaries;
  partitionRegistry = partitions;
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
function formatDateFilterDisplay(value) {
  if (!value) return "Select date";
  const date = new Date(String(value) + "T00:00:00Z");
  if (Number.isNaN(date.getTime())) return "Select date";
  const parts = new Intl.DateTimeFormat("en", {
    weekday: "short", month: "short", day: "2-digit", timeZone: "UTC"
  }).formatToParts(date);
  const part = type => parts.find(item => item.type === type)?.value || "";
  return part("weekday") + ", " + part("month") + " " + part("day");
}
function syncDateFilterDisplays() {
  ["dateFromFilter", "dateToFilter"].forEach(id => {
    const display = $(id.replace("Filter", "Display"));
    if (display) display.textContent = formatDateFilterDisplay($(id).value);
  });
}
function syncTransactionDateDisplays() {
  ["dateInput", "editDate"].forEach(id => {
    const input = $(id);
    const display = $(id + "Display");
    if (input && display) display.textContent = formatDateFilterDisplay(input.value);
  });
}
function setHistoryRange(start, end, month, activePeriod, shouldRender = true) {
  $("dateFromFilter").value = start;
  $("dateToFilter").value = end;
  syncDateFilterDisplays();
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
function updateAccountOptions(accounts) {
  const filter = $("accountFilters");
  const current = selectedAccount;
  filter.innerHTML = viewFunctions.renderAccountFilters(accounts, current, escapeHTML);
  filter.querySelectorAll("[data-account]").forEach(button => button.addEventListener("click", () => {
    selectedAccount = button.dataset.account;
    renderLedger();
    updateAccountOptions(accounts);
  }));
}
async function openPartitionDetail(name) {
  const accountKey = domainFunctions.canonicalPartitionKey(name);
  if (!Object.prototype.hasOwnProperty.call(getAccountComposition(), accountKey)) return;
  selectedPartition = accountKey;
  partitionTransactions = sortTransactions(await storageFunctions.getRecentTransactionsByAccount(accountKey, 20));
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
  const showAllColumns = containerId === "movementRows";
  activeMovementIndexes[containerId] = selected;
  cards.forEach((card, index) => {
    const name = card.querySelector(".account-input").value.trim() || "Partition " + (index + 1);
    card.hidden = !showAllColumns && index !== selected;
    card.setAttribute("aria-label", name + " composition");
  });
  const partitionTabs = showAllColumns ? "" : cards.map((card, index) => {
    const name = card.querySelector(".account-input").value.trim() || "Partition " + (index + 1);
    const amount = card.querySelector(".movement-value").textContent;
    return '<button type="button" class="movement-tab" aria-pressed="' + (index === selected) + '" data-movement-index="' + index + '"><span>' + escapeHTML(name) + '</span><small>' + escapeHTML(amount) + '</small></button>';
  }).join("");
  tabs.innerHTML = '<button type="button" class="movement-tab-add" aria-label="Add partition"><svg class="octicon" aria-hidden="true"><use href="#plus-16"></use></svg></button>' + partitionTabs;
  tabs.querySelector(".movement-tab-add").addEventListener("click", () => addMovementRow("", containerId));
  tabs.querySelectorAll("[data-movement-index]").forEach(button => button.addEventListener("click", () => {
    activeMovementIndexes[containerId] = Number(button.dataset.movementIndex);
    renderMovementTabs(containerId);
  }));
}
function movementTemplate(account = "") {
  return viewFunctions.renderMovementTemplate(account, { denominations: DENOMINATIONS, escapeHTML });
}
function syncMovementPartitionType(card) {
  const name = card.querySelector(".account-input");
  const type = card.querySelector(".partition-type-input");
  if (!name || !type) return;
  const key = canonicalPartitionKey(name.value);
  const partition = partitionRegistry.find(item => item.account === key);
  if (partition) {
    type.value = partition.type;
    type.disabled = true;
    type.dataset.currentType = partition.type;
  } else {
    type.disabled = false;
    type.value = type.dataset.newType || "physical";
  }
}
function addMovementRow(account, containerId = "movementRows") {
  activeMovementIndexes[containerId] = $(containerId).querySelectorAll(".movement-card").length;
  const card = movementFormFunctions.addMovementRow($(containerId), account, {
    denominations: DENOMINATIONS, numeric, entryAmount, formatMoney,
    createTemplateContainer: () => document.createElement("div"),
    renderTemplate: movementTemplate,
    updateTotals: () => updateEntryTotal(containerId)
  });
  syncMovementPartitionType(card);
  const name = card.querySelector(".account-input");
  const type = card.querySelector(".partition-type-input");
  name.addEventListener("input", () => syncMovementPartitionType(card));
  name.addEventListener("change", () => syncMovementPartitionType(card));
  type.addEventListener("change", () => { type.dataset.newType = type.value; });
  return card;
}
function inferMovementMode(entry) {
  return domainFunctions.inferMovementMode(entry);
}
function readMovement(card) {
  return {
    ...movementFormFunctions.readMovement(card, {
      denominations: DENOMINATIONS, numeric, entryAmount
    }),
    partitionType: card.querySelector(".partition-type-input")?.value || "physical"
  };
}
function hasMovementAmount(entry) {
  return entry.counts.some(count => numeric(count) !== 0) || numeric(entry.digital) !== 0;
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
  syncTransactionDateDisplays();
  $("editMovementRows").innerHTML = "";
  $("editMovementTabs").innerHTML = "";
  activeMovementIndexes.editMovementRows = 0;
  item.entries.forEach(entry => {
    const card = addMovementRow(entry.displayName || entry.account, "editMovementRows");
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
    const entries = [...$("editMovementRows").querySelectorAll(".movement-card")].map(readMovement).filter(hasMovementAmount);
    await ensurePartitionRegistry(entries);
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
function buildTransfer(source, destination, amount, medium) {
  return domainFunctions.buildTransfer(source, destination, amount, medium, DENOMINATIONS);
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
      $("transferMedium").value,
      current
    );
    if (!entries) return;
    $("movementRows").innerHTML = "";
    $("movementTabs").innerHTML = "";
    activeMovementIndexes.movementRows = 0;
    entries.forEach(entry => {
      const card = addMovementRow(entry.displayName || entry.account);
      const type = card.querySelector(".partition-type-input");
      const account = canonicalPartitionKey(entry.account);
      if (!partitionRegistry.some(partition => partition.account === account)) {
        type.value = "physical";
        type.dataset.newType = "physical";
      }
      DENOMINATIONS.forEach((denomination, index) => {
        const input = card.querySelector('[data-denom="' + denomination + '"]');
        if (input) input.value = String(entry.counts[index] ?? 0);
      });
      card.querySelector(".digital-input").value = String(entry.digital);
      updateEntryTotal();
    });
    activeMovementIndexes.movementRows = 0;
    updateEntryTotal();
    if (!$("descriptionInput").value.trim()) $("descriptionInput").value = "Transfer: " + entries[0].displayName + " to " + entries[1].displayName;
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
    const movements = [...$("movementRows").querySelectorAll(".movement-card")].map(readMovement).filter(hasMovementAmount);
    await ensurePartitionRegistry(movements);
    await transactionController.createTransaction({
      date: $("dateInput").value,
      description: $("descriptionInput").value,
      movements
    });
    $("transactionForm").reset();
    $("movementRows").innerHTML = "";
    addMovementRow(recentTransactions.at(-1)?.entries?.[0]?.displayName || "");
    $("dateInput").value = localDateString();
    syncTransactionDateDisplays();
    $("formError").textContent = "";
    showScreen("dashboardScreen");
    toast("Transaction saved on this device");
  } catch (error) {
    $("formError").textContent = "Could not save this transaction: " + error.message;
  }
}


async function init() {
  initAppearancePreference();
  try {
    await storageFunctions.openDatabase(transactionDateKey);
    const storageStatusLabel = $("storageStatus");
    const storageStatusPill = $("storageStatusPill");
    if (storageStatusLabel && storageStatusPill) {
      let storageStatusResolved = false;
      const pendingStatusTimer = setTimeout(() => {
        if (storageStatusResolved) return;
        storageStatusLabel.textContent = "Storage status not confirmed";
        storageStatusPill.setAttribute("aria-label", "On-device storage status not confirmed");
        storageStatusPill.title = "The browser has not yet responded to its persistent-storage request. The wallet is still stored locally, but protection from automatic eviction is not confirmed. Clearing site data, removing the browser profile, resetting the browser, or losing the device can erase it.";
      }, 5000);
      void storageFunctions.requestPersistentStorage().then(status => {
        storageStatusResolved = true;
        clearTimeout(pendingStatusTimer);
        storageStatusLabel.textContent = "Stored on this device";
        storageStatusPill.setAttribute("aria-label", status.persisted
          ? "On-device storage protected"
          : "On-device storage may be cleared");
        storageStatusPill.title = status.persisted
          ? "The browser granted persistent storage. Clearing site data, removing the browser profile, resetting the browser, or losing the device can still erase this wallet."
          : "The browser did not grant persistent storage, or this feature is unavailable. The wallet remains stored locally, but browser storage may be cleared automatically. Clearing site data, removing the browser profile, resetting the browser, or losing the device can also erase it.";
      });
    }
    applyHistoryPeriod("month", false);
    await refreshState();
    addMovementRow(recentTransactions.at(-1)?.entries?.[0]?.displayName || "");
    $("dateInput").value = localDateString();
    document.querySelectorAll("[data-screen]").forEach(button => button.addEventListener("click", () => showScreen(button.dataset.screen)));
    $("searchInput").addEventListener("input", () => { ledgerLimit = 50; renderLedger(); });
    ["dateFromFilter", "dateToFilter"].forEach(id => {
      $(id).addEventListener("input", syncDateFilterDisplays);
      $(id).addEventListener("change", () => {
      syncDateFilterDisplays();
      syncHistoryNavigationFromCustomRange();
      ledgerLimit = 50;
      renderLedger();
      });
    });
    document.querySelectorAll("[data-history-period]").forEach(button => button.addEventListener("click", () => applyHistoryPeriod(button.dataset.historyPeriod)));
    $("historyMonth").addEventListener("change", event => applyHistoryMonth(event.target.value));
    $("previousHistoryMonth").addEventListener("click", () => shiftHistoryMonth(-1));
    $("nextHistoryMonth").addEventListener("click", () => shiftHistoryMonth(1));
    $("clearDateFilters").addEventListener("click", () => {
      setHistoryRange("", "", "", null);
    });
    $("loadMoreTransactions").addEventListener("click", () => { ledgerLimit += 50; renderLedger(); });
    $("managePartitionsButton").addEventListener("click", openPartitionManager);
    $("closePartitionManager").addEventListener("click", () => $("partitionManagerDialog").close());
    $("createPartitionButton").addEventListener("click", createManagedPartition);
    $("partitionManagerList").addEventListener("change", event => {
      const select = event.target.closest("[data-partition-type]");
      if (select) updateManagedPartitionType(select);
    });
    $("partitionManagerList").addEventListener("click", event => {
      const button = event.target.closest("[data-toggle-partition-hidden]");
      if (button) toggleManagedPartitionVisibility(button);
    });
    ["accountGrid", "allAccounts"].forEach(id => $(id).addEventListener("click", event => {
      if (event.target.closest("[data-manage-partitions]")) openPartitionManager();
    }));
    $("reconcileButton").addEventListener("click", () => openCashReconciliation());
    $("backToPartitions").addEventListener("click", () => showScreen("accountsScreen"));
    $("partitionReconcileButton").addEventListener("click", () => openCashReconciliation(selectedPartition));
    $("partitionSeeAll").addEventListener("click", async () => {
      if (!selectedPartition) return;
      selectedAccount = selectedPartition;
      $("searchInput").value = "";
      ledgerLimit = 50;
      await renderLedger();
      const accounts = getAccountComposition();
      const filters = Object.entries(accounts).sort(([, a], [, b]) => a.displayName.localeCompare(b.displayName)).map(([account, detail]) => ({ account, displayName: detail.displayName }));
      updateAccountOptions(filters);
      showScreen("ledgerScreen");
    });
    ["accountGrid", "allAccounts"].forEach(id => $(id).addEventListener("click", event => {
      const button = event.target.closest("[data-open-partition]");
      if (button) openPartitionDetail(button.dataset.openPartition);
    }));
    $("reconcileAccount").addEventListener("change", () => { syncReconciliationSections(); refreshReconcileResult(); });
    $("reconcileDenominations").addEventListener("input", refreshReconcileResult);
    $("reconcileDigitalCount").addEventListener("input", refreshReconcileResult);
    $("closeReconcile").addEventListener("click", () => $("reconcileDialog").close());
    $("guidedTransferButton").addEventListener("click", () => {
      const panel = $("guidedTransferPanel");
      panel.hidden = !panel.hidden;
      $("guidedTransferButton").setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) {
        $("transferSource").value ||= recentTransactions.at(-1)?.entries?.[0]?.displayName || "";
        $("transferSource").focus();
      }
    });
    $("applyTransferButton").addEventListener("click", applyGuidedTransfer);
    $("dateInput").addEventListener("input", syncTransactionDateDisplays);
    $("dateInput").addEventListener("change", syncTransactionDateDisplays);
    $("editDate").addEventListener("input", syncTransactionDateDisplays);
    $("editDate").addEventListener("change", syncTransactionDateDisplays);
    syncTransactionDateDisplays();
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
if (typeof module !== "undefined" && module.exports) module.exports = { sortTransactions, moneyNumber, numeric, canonicalPartitionKey, validatePartitionName, validateTransactionRecord, mergeEditedTransaction, createTransactionRecord, entryAmount, transactionNet, localDateString, formatMoney, signedMoney, escapeHTML, getAccountComposition, getTotalComposition, getRecentDescriptions, transactionDateKey, matchesDateRange, buildTransfer, calculateCashReconciliation, inferMovementMode };
if (typeof document !== "undefined") {
  configureServiceWorkerUpdates();
  init();
}