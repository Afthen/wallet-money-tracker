const DB_NAME = "wallet-money-tracker";
const DB_VERSION = 1;
const STORE = "transactions";
const META = "metadata";
const DENOMINATIONS = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
const $ = (id) => document.getElementById(id);
let db;
let transactions = [];
let selectedAccount = "all";
let ledgerLimit = 50;
let toastTimer;
let editingTransactionId = null;
let selectedPartition = null;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE, { keyPath: "id" });
      if (!database.objectStoreNames.contains(META)) database.createObjectStore(META, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function transaction(store, mode = "readonly") {
  return db.transaction(store, mode).objectStore(store);
}
function getMeta(key) {
  return new Promise((resolve, reject) => {
    const request = transaction(META).get(key);
    request.onsuccess = () => resolve(request.result?.value);
    request.onerror = () => reject(request.error);
  });
}
function setMeta(key, value) {
  return new Promise((resolve, reject) => {
    const request = transaction(META, "readwrite").put({ key, value });
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
}
function getAllTransactions() {
  return new Promise((resolve, reject) => {
    const request = transaction(STORE).getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}
function sortTransactions(records) {
  return [...records].sort((a, b) => {
    if (a.imported !== b.imported) return a.imported ? -1 : 1;
    if (a.imported && b.imported) return (a.sourceRow || 0) - (b.sourceRow || 0);
    return Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0);
  });
}
function saveTransaction(item) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(item);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("Could not save transaction."));
    tx.onabort = () => reject(tx.error || new Error("Saving transaction was interrupted."));
  });
}
function moneyNumber(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw === "—" || raw === "-") return 0;
  const negative = /\(.*\)/.test(raw) || /^-/.test(raw);
  const number = Number(raw.replace(/[₱,\s()]/g, ""));
  return Number.isFinite(number) ? (negative ? -Math.abs(number) : number) : 0;
}
function numeric(value) {
  const n = Number(String(value ?? "").trim());
  return Number.isFinite(n) ? n : 0;
}
function parseLegacyTSV(text) {
  const normalizedText = text.replace(/^\uFEFF/, "");
  if (/=ArrayFormula\s*\(/i.test(normalizedText.slice(0, 12000))) {
    throw new Error("This is the formula-version spreadsheet export, not the plaintext transaction export. Choose the plaintext/TSV export to import historical transactions.");
  }
  const lines = normalizedText.split(/\r?\n/);
  const result = [];
  let currentDate = "";
  let current = null;
  let sequence = 0;
  for (let i = 2; i < lines.length; i++) {
    const columns = lines[i].split("\t");
    while (columns.length < 15) columns.push("");
    if (columns[0].trim()) currentDate = columns[0].trim();
    const description = columns[1].trim();
    const account = columns[2].trim();
    if (description) {
      current = {
        id: "legacy-" + (++sequence),
        date: currentDate || "Date not recorded",
        description,
        entries: [],
        imported: true,
        sourceRow: i + 1,
        sourceNetAmount: moneyNumber(columns[14])
      };
      result.push(current);
    }
    if (!current) continue;
    const counts = DENOMINATIONS.map((_, index) => numeric(columns[3 + index]));
    const digital = moneyNumber(columns[12]);
    const calculated = counts.reduce((sum, count, index) => sum + count * DENOMINATIONS[index], 0) + digital;
    const sourceAmount = moneyNumber(columns[13]);
    if (calculated === 0 && sourceAmount === 0) continue;
    // Merged spreadsheet cells export their value only in the top-left cell.
    // Match the formula summary: use the current description when Partition is blank.
    const effectiveAccount = account || description || current.description;
    current.entries.push({
      account: effectiveAccount,
      counts,
      digital,
      amount: calculated,
      sourceAmount
    });
  }
  return result.filter(item => item.entries.length > 0).map(validateTransactionRecord);
}
function entryAmount(entry) {
  const counts = Array.isArray(entry.counts) ? entry.counts : [];
  return counts.reduce((sum, count, index) => sum + numeric(count) * DENOMINATIONS[index], 0) + numeric(entry.digital);
}
function transactionNet(item) {
  return item.entries.reduce((sum, entry) => sum + entryAmount(entry), 0);
}
let needsLegacyImport = false;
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
  await new Promise((resolve, reject) => {
    const tx = db.transaction([STORE, META], "readwrite");
    const store = tx.objectStore(STORE);
    plan.toAdd.forEach(item => store.add(item));
    tx.objectStore(META).put({ key: "legacyImportComplete", value: { importedAt, count: parsed.length, source: file.name || "local spreadsheet export" } });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("Historical import failed."));
    tx.onabort = () => reject(tx.error || new Error("Import was interrupted."));
  });
  needsLegacyImport = false;
  transactions = sortTransactions(await getAllTransactions());
  render();
  const added = plan.toAdd.length;
  toast(added.toLocaleString() + " historical transactions imported; " + plan.skipped.toLocaleString() + " matching records skipped");
}
function localDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return year + "-" + month + "-" + day;
}
function transactionDateKey(value) {
  const raw = String(value ?? "").trim();
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  let year, month, day;
  if (iso) {
    year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]);
  } else {
    const legacy = raw.match(/^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s*)?([A-Za-z]{3})\s+(\d{1,2})(?:,\s*(\d{4}))?$/i);
    if (!legacy) return "";
    const months = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
    month = months[legacy[1].toLowerCase()];
    day = Number(legacy[2]);
    year = legacy[3] ? Number(legacy[3]) : 2026;
  }
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return "";
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return "";
  return String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
}
function matchesDateRange(value, start = "", end = "") {
  if (!start && !end) return true;
  const key = transactionDateKey(value);
  return Boolean(key) && (!start || key >= start) && (!end || key <= end);
}
function formatMoney(value) {
  return new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0);
}
function signedMoney(value) {
  return (value > 0 ? "+" : "") + formatMoney(value);
}
function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}
function getAccountComposition(records = transactions) {
  // Partition names are user data; a null-prototype map keeps names like __proto__ safe.
  const accounts = Object.create(null);
  records.forEach(item => item.entries.forEach(entry => {
    if (!accounts[entry.account]) accounts[entry.account] = { counts: Array(DENOMINATIONS.length).fill(0), digital: 0 };
    (Array.isArray(entry.counts) ? entry.counts : []).forEach((count, index) => { if (index < DENOMINATIONS.length) accounts[entry.account].counts[index] += numeric(count); });
    accounts[entry.account].digital += numeric(entry.digital);
  }));
  Object.values(accounts).forEach(account => {
    account.cash = account.counts.reduce((sum, count, index) => sum + count * DENOMINATIONS[index], 0);
    account.total = account.cash + account.digital;
  });
  return accounts;
}
function getTotalComposition(records = transactions) {
  const accounts = Object.values(getAccountComposition(records));
  const cash = accounts.reduce((sum, account) => sum + account.cash, 0);
  const digital = accounts.reduce((sum, account) => sum + account.digital, 0);
  return { cash, digital, total: cash + digital };
}
function getRecentDescriptions(records = transactions, limit = 8) {
  const maximum = Number.isSafeInteger(limit) ? Math.max(0, limit) : 8;
  if (maximum === 0) return [];
  const seen = new Set();
  const descriptions = [];
  for (const record of [...records].reverse()) {
    const description = typeof record.description === "string" ? record.description.trim() : "";
    if (!description) continue;
    const key = description.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    descriptions.push(description);
    if (descriptions.length >= maximum) break;
  }
  return descriptions;
}
function renderDescriptionSuggestions() {
  $("descriptionSuggestions").innerHTML = getRecentDescriptions().map(description =>
    '<option value="' + escapeHTML(description) + '"></option>'
  ).join("");
}
function getBalances() {
  return Object.fromEntries(Object.entries(getAccountComposition()).map(([name, account]) => [name, account.total]));
}
function calculateCashReconciliation(expectedCounts, countedCounts) {
  if (!Array.isArray(expectedCounts) || expectedCounts.length !== DENOMINATIONS.length ||
      !Array.isArray(countedCounts) || countedCounts.length !== DENOMINATIONS.length) {
    throw new Error("A cash count must include all nine denominations.");
  }
  const counted = countedCounts.map(value => {
    const number = typeof value === "number" ? value : Number(String(value ?? "").trim());
    if (!Number.isSafeInteger(number) || number < 0) throw new Error("Counted cash must use non-negative whole numbers.");
    return number;
  });
  const expected = expectedCounts.map(value => numeric(value));
  const expectedTotal = expected.reduce((sum, count, index) => sum + count * DENOMINATIONS[index], 0);
  const countedTotal = counted.reduce((sum, count, index) => sum + count * DENOMINATIONS[index], 0);
  const differences = counted.map((count, index) => count - expected[index]);
  const denominationDetails = differences.map((difference, index) => ({
    denomination: DENOMINATIONS[index], expected: expected[index], counted: counted[index], difference
  }));
  return { expectedTotal, countedTotal, variance: countedTotal - expectedTotal, differences, denominationDetails };
}
function refreshReconcileResult() {
  const account = $("reconcileAccount").value;
  const inputs = [...$("reconcileDenominations").querySelectorAll("[data-count-denom]")];
  const values = inputs.map(input => input.value.trim());
  const result = $("reconcileResult");
  if (!account) { result.textContent = "Choose a partition."; return; }
  if (values.some(value => value === "")) { result.textContent = "Enter all nine denomination counts to compare."; return; }
  try {
    const expected = getAccountComposition()[account]?.counts || Array(DENOMINATIONS.length).fill(0);
    const comparison = calculateCashReconciliation(expected, values);
    const variance = comparison.variance;
    const mismatches = comparison.denominationDetails.filter(item => item.difference !== 0);
    const mismatchHTML = mismatches.length
      ? '<div class="reconcile-mismatches">' + mismatches.map(item => '<div><span>₱' + item.denomination + '</span><span>Ledger ' + item.expected + ' · Counted ' + item.counted + ' · ' + (item.difference > 0 ? "+" : "") + item.difference + '</span></div>').join("") + '</div>'
      : '<p class="reconcile-match-note">All denomination counts match.</p>';
    result.innerHTML = '<div class="reconcile-totals"><span>Ledger cash<b>' + formatMoney(comparison.expectedTotal) + '</b></span><span>Counted cash<b>' + formatMoney(comparison.countedTotal) + '</b></span></div><strong class="reconcile-variance ' + (variance === 0 ? "balanced" : "unbalanced") + '">' + (variance > 0 ? "Over by " : variance < 0 ? "Short by " : "Balanced · ") + formatMoney(Math.abs(variance)) + '</strong>' + mismatchHTML;
  } catch (error) {
    result.textContent = error.message;
  }
}
function openCashReconciliation(preselectedAccount = "") {
  const names = Object.keys(getAccountComposition()).sort((a, b) => a.localeCompare(b));
  $("reconcileAccount").innerHTML = names.map(name => '<option value="' + escapeHTML(name) + '">' + escapeHTML(name) + '</option>').join("");
  if (names.includes(preselectedAccount)) $("reconcileAccount").value = preselectedAccount;
  $("reconcileDenominations").innerHTML = DENOMINATIONS.map(value => '<label class="denom-field">₱' + value + '<input type="number" min="0" step="1" inputmode="numeric" data-count-denom="' + value + '" placeholder="Count"></label>').join("");
  $("reconcileResult").textContent = "Enter all nine denomination counts to compare.";
  if (!names.length) { toast("Import or add a partition before reconciling cash"); return; }
  $("reconcileDialog").showModal();
  $("reconcileDenominations").querySelector("input")?.focus();
}
function renderAccountDetail(name, account) {
  return '<button type="button" class="account-detail account-composition" data-open-partition="' + escapeHTML(name) + '"><span class="account-detail-copy"><strong>' + escapeHTML(name) + '</strong><small>Balance details and activity</small></span><span class="account-detail-total">' + formatMoney(account.total) + '</span></button>';
}
function renderAccountCard(name, amount) {
  return '<button type="button" class="account-card" data-open-partition="' + escapeHTML(name) + '"><span class="account-name">' + escapeHTML(name) + '</span><span class="account-balance">' + formatMoney(amount) + '</span><span class="account-meta">View partition</span></button>';
}
function renderPartitionActivity(item, accountName) {
  const entries = item.entries.filter(entry => entry.account === accountName);
  const amount = entries.reduce((sum, entry) => sum + entryAmount(entry), 0);
  const counts = DENOMINATIONS.map((denomination, index) => entries.reduce((sum, entry) => sum + numeric(entry.counts?.[index]), 0));
  const cashParts = counts.map((count, index) => count ? count + ' × ₱' + DENOMINATIONS[index] : '').filter(Boolean);
  const digital = entries.reduce((sum, entry) => sum + numeric(entry.digital), 0);
  if (digital) cashParts.push('Digital ' + signedMoney(digital));
  const hasCash = entries.some(entry => Array.isArray(entry.counts) && entry.counts.some(count => numeric(count) !== 0));
  const hasDigital = entries.some(entry => numeric(entry.digital) !== 0);
  const mode = hasCash && hasDigital ? 'mixed' : hasCash ? 'cash' : 'digital';
  const modeLabel = mode === 'cash' ? 'Physical cash' : mode === 'mixed' ? 'Cash + digital' : 'Digital';
  const detail = modeLabel + (cashParts.length ? ' · ' + cashParts.join(' · ') : '');
  return '<article class="transaction-item partition-activity-item" data-movement-mode="' + mode + '"><div class="transaction-main"><div class="transaction-description">' + escapeHTML(item.description) + '</div><div class="transaction-meta">' + escapeHTML(item.date) + ' · <span class="movement-type-label">' + modeLabel + '</span>' + (cashParts.length ? ' · ' + escapeHTML(cashParts.join(' · ')) : '') + '</div></div><div class="transaction-amount ' + (amount > 0 ? 'positive' : amount < 0 ? 'negative' : '') + '">' + signedMoney(amount) + '</div></article>';
}
function renderPartitionDetail() {
  const account = selectedPartition ? getAccountComposition()[selectedPartition] : null;
  if (!account) {
    $('partitionDetailName').textContent = 'Partition unavailable';
    $('partitionDetailBalance').textContent = formatMoney(0);
    $('partitionCashBalance').textContent = 'Cash ' + formatMoney(0);
    $('partitionDigitalBalance').textContent = 'Digital ' + formatMoney(0);
    $('partitionDenominations').innerHTML = '<p class="composition-empty">This partition is no longer in the ledger.</p>';
    $('partitionActivity').innerHTML = '<div class="empty-state">No activity available.</div>';
    $('partitionSeeAll').hidden = true;
    return;
  }
  $('partitionDetailName').textContent = selectedPartition;
  $('partitionDetailBalance').textContent = formatMoney(account.total);
  $('partitionCashBalance').textContent = 'Cash ' + formatMoney(account.cash);
  $('partitionDigitalBalance').textContent = 'Digital ' + formatMoney(account.digital);
  const denominations = account.counts.map((count, index) => count
    ? '<span>' + count.toLocaleString() + ' × ₱' + DENOMINATIONS[index] + '</span>'
    : '').filter(Boolean).join('');
  $('partitionDenominations').innerHTML = denominations || '<p class="composition-empty">No physical cash recorded.</p>';
  const activity = [...transactions].reverse().filter(item => item.entries.some(entry => entry.account === selectedPartition));
  $('partitionActivity').innerHTML = activity.length
    ? activity.slice(0, 20).map(item => renderPartitionActivity(item, selectedPartition)).join('')
    : '<div class="empty-state">No transactions for this partition yet.</div>';
  $('partitionSeeAll').hidden = !activity.length;
}
function renderTransaction(item, actions = false) {
  const net = transactionNet(item);
  const detail = item.entries.map(entry => entry.account + " " + signedMoney(entryAmount(entry))).join(" · ") || "No partition";
  const symbol = net > 0 ? "↗" : net < 0 ? "↘" : "⇄";
  const movementDetails = item.entries.map(entry => {
    const cash = entry.counts.map((count, index) => count ? count + " × ₱" + DENOMINATIONS[index] : "").filter(Boolean);
    const parts = cash.concat(entry.digital ? ["Digital " + signedMoney(entry.digital)] : []);
    const mode = inferMovementMode(entry);
    const modeLabel = mode === "cash" ? "Physical cash" : mode === "mixed" ? "Cash + digital" : "Digital";
    return '<div class="transaction-breakdown-row" data-movement-mode="' + mode + '"><div><strong>' + escapeHTML(entry.account) + '</strong><small><span class="movement-type-label">' + modeLabel + '</span>' + (parts.length ? ' · ' + escapeHTML(parts.join(" · ")) : '') + '</small></div><span>' + signedMoney(entryAmount(entry)) + '</span></div>';
  }).join("");
  return '<article class="transaction-item"><div class="transaction-icon">' + symbol + '</div><div class="transaction-main"><div class="transaction-description">' + escapeHTML(item.description) + '</div><div class="transaction-meta">' + escapeHTML(item.date) + ' · ' + escapeHTML(detail) + '</div></div><div class="transaction-amount ' + (net > 0 ? "positive" : net < 0 ? "negative" : "") + '">' + signedMoney(net) + '</div><details class="transaction-breakdown"><summary>Movement details</summary>' + movementDetails + '</details>' + (actions ? '<div class="transaction-actions"><button type="button" data-edit="' + escapeHTML(item.id) + '" aria-label="Edit transaction">Edit</button><button type="button" data-delete="' + escapeHTML(item.id) + '" aria-label="Delete transaction">Delete</button></div>' : '') + '</article>';
}
function render() {
  $("legacyImportPanel").hidden = !needsLegacyImport;
  const composition = getAccountComposition();
  const aggregate = getTotalComposition();
  const balances = Object.fromEntries(Object.entries(composition).map(([name, account]) => [name, account.total]));
  const accountNames = Object.keys(balances).sort((a, b) => a.localeCompare(b));
  if (selectedAccount !== "all" && !accountNames.includes(selectedAccount)) selectedAccount = "all";
  const total = aggregate.total;
  $("totalBalance").textContent = formatMoney(total);
  $("totalCashBalance").textContent = formatMoney(aggregate.cash);
  $("totalDigitalBalance").textContent = formatMoney(aggregate.digital);
  $("accountCount").textContent = accountNames.length + (accountNames.length === 1 ? " partition" : " partitions");
  $("transactionCount").textContent = transactions.length.toLocaleString() + " transactions";
  $("accountGrid").innerHTML = accountNames.length ? accountNames.map(name => renderAccountCard(name, balances[name])).join("") : '<div class="empty-state">No partitions yet.</div>';
  $("accountNameList").innerHTML = accountNames.map(name => '<option value="' + escapeHTML(name) + '"></option>').join("");
  $("allAccounts").innerHTML = accountNames.length ? accountNames.map(name => renderAccountDetail(name, composition[name])).join("") : '<div class="empty-state">No partitions yet.</div>';
  renderPartitionDetail();
  renderDescriptionSuggestions();
  const recent = [...transactions].reverse().slice(0, 6);
  $("recentTransactions").innerHTML = recent.length ? recent.map(renderTransaction).join("") : '<div class="empty-state">Your recent activity will appear here.</div>';
  renderLedger();
  updateAccountOptions(accountNames);
}
function renderLedger() {
  const query = $("searchInput").value.trim().toLowerCase();
  const startDate = $("dateFromFilter").value;
  const endDate = $("dateToFilter").value;
  const filtered = [...transactions].sort((a, b) => { if (a.imported !== b.imported) return a.imported ? -1 : 1; if (a.imported && b.imported) return (a.sourceRow || 0) - (b.sourceRow || 0); return Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0); }).reverse().filter(item => {
    const accountMatch = selectedAccount === "all" || item.entries.some(entry => entry.account === selectedAccount);
    const textMatch = !query || item.description.toLowerCase().includes(query) || item.entries.some(entry => entry.account.toLowerCase().includes(query));
    const dateMatch = matchesDateRange(item.date, startDate, endDate);
    return accountMatch && textMatch && dateMatch;
  });
  $("ledgerSummary").textContent = Math.min(filtered.length, ledgerLimit).toLocaleString() + " of " + filtered.length.toLocaleString() + " transactions shown";
  $("ledgerTransactions").innerHTML = filtered.length ? filtered.slice(0, ledgerLimit).map(item => renderTransaction(item, true)).join("") : '<div class="empty-state">No matching transactions.</div>';
  const more = $("loadMoreTransactions");
  if (more) { more.hidden = filtered.length <= ledgerLimit; more.textContent = "Load more (" + (filtered.length - ledgerLimit).toLocaleString() + " remaining)"; }
}
function updateAccountOptions(names) {
  const filter = $("accountFilters");
  const current = selectedAccount;
  filter.innerHTML = '<button class="filter-chip ' + (current === "all" ? "selected" : "") + '" data-account="all">All partitions</button>' + names.map(name => '<button class="filter-chip ' + (current === name ? "selected" : "") + '" data-account="' + escapeHTML(name) + '">' + escapeHTML(name) + '</button>').join("");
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
  document.querySelectorAll(".screen").forEach(screen => screen.classList.toggle("active", screen.id === screenId));
  const activeNavScreen = screenId === "partitionDetailScreen" ? "accountsScreen" : screenId;
  document.querySelectorAll(".nav-item").forEach(button => button.classList.toggle("active", button.dataset.screen === activeNavScreen));
  if (screenId === "addScreen" && !$("dateInput").value) $("dateInput").value = localDateString();
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function toast(message, action = null) {
  const element = $("toast");
  element.replaceChildren(document.createTextNode(message));
  if (action?.label && typeof action.run === "function") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toast-action";
    button.textContent = action.label;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await action.run(); }
      catch (error) { toast("Could not undo: " + error.message); }
      finally { element.classList.remove("show"); }
    }, { once: true });
    element.appendChild(button);
  }
  element.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove("show"), action ? 8000 : 2300);
}
function movementTemplate(account = "") {
  const denominationFields = DENOMINATIONS.map(value => '<label class="denom-field">₱' + value + '<input type="number" step="1" inputmode="numeric" data-denom="' + value + '" value="0"></label>').join("");
  return '<div class="movement-card"><div class="movement-top"><span class="movement-title">Partition movement</span><button class="remove-movement" type="button" aria-label="Remove partition movement">×</button></div><label class="field-label movement-mode-label">Money type<select class="movement-mode"><option value="digital">Digital</option><option value="cash">Physical cash</option><option value="mixed">Cash + digital</option></select></label><label class="denom-field digital-field">Amount (₱)<input class="digital-input" type="number" step="0.01" inputmode="decimal" value="0"></label><label class="field-label account-field">Partition<input class="account-input" list="accountNameList" value="' + escapeHTML(account) + '" aria-label="Partition name" placeholder="Partition name"></label><div class="movement-amount">Movement total: <span class="movement-value">₱0.00</span></div><details class="denom-details" hidden><summary>Physical cash denominations</summary><div class="denom-grid">' + denominationFields + '</div></details></div>';
}
function addMovementRow(account, containerId = "movementRows") {
  const container = document.createElement("div");
  container.innerHTML = movementTemplate(account);
  const card = container.firstElementChild;
  const rows = $(containerId);
  card.querySelector(".remove-movement").addEventListener("click", () => {
    if (rows.children.length > 1) { card.remove(); updateEntryTotal(containerId); }
  });
  card.querySelectorAll("input").forEach(input => input.addEventListener("input", () => updateEntryTotal(containerId)));
  card.querySelector(".movement-mode").addEventListener("change", event => {
    setMovementMode(card, event.target.value);
    updateEntryTotal(containerId);
  });
  setMovementMode(card, "digital");
  rows.appendChild(card);
  updateEntryTotal(containerId);
  return card;
}
function setMovementMode(card, mode) {
  card.querySelector(".movement-mode").value = mode;
  card.querySelector(".digital-field").hidden = mode === "cash";
  const denominations = card.querySelector(".denom-details");
  denominations.hidden = mode === "digital";
  denominations.open = mode !== "digital";
}
function inferMovementMode(entry) {
  const hasCash = Array.isArray(entry?.counts) && entry.counts.some(value => numeric(value) !== 0);
  const hasDigital = numeric(entry?.digital) !== 0;
  return hasCash && hasDigital ? "mixed" : hasCash ? "cash" : "digital";
}
function readMovement(card) {
  const mode = card.querySelector(".movement-mode").value;
  const counts = mode === "digital" ? Array(DENOMINATIONS.length).fill(0) : DENOMINATIONS.map(value => numeric(card.querySelector('[data-denom="' + value + '"]').value));
  const digital = mode === "cash" ? 0 : numeric(card.querySelector(".digital-input").value);
  return { account: card.querySelector(".account-input").value.trim(), counts, digital, amount: counts.reduce((sum, count, index) => sum + count * DENOMINATIONS[index], 0) + digital };
}
function updateEntryTotal(containerId = "movementRows") {
  const movements = [...$(containerId).querySelectorAll(".movement-card")];
  let total = 0;
  movements.forEach(card => {
    const entry = readMovement(card);
    total += entry.amount;
    card.querySelector(".movement-value").textContent = formatMoney(entry.amount);
  });
  $(containerId === "editMovementRows" ? "editEntryNet" : "entryNet").textContent = formatMoney(total);
}
async function exportBackup() {
  const backup = { app: "Wallet Money Tracker", version: 1, exportedAt: new Date().toISOString(), transactions };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "wallet-money-tracker-backup.json";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("Backup exported");
}

function validateTransactionRecord(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("A transaction must be an object.");
  if (typeof item.id !== "string" || !item.id.trim()) throw new Error("Every transaction needs a non-empty id.");
  if (typeof item.description !== "string" || !item.description.trim()) throw new Error("Every transaction needs a description.");
  if (typeof item.date !== "string" || !item.date.trim()) throw new Error("Every transaction needs a date.");
  if (!Array.isArray(item.entries) || !item.entries.length) throw new Error("Every transaction needs at least one partition movement.");
  const entries = item.entries.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Movement " + (index + 1) + " is invalid.");
    if (typeof entry.account !== "string" || !entry.account.trim()) throw new Error("Movement " + (index + 1) + " needs a partition name.");
    if (!Array.isArray(entry.counts) || entry.counts.length !== DENOMINATIONS.length) throw new Error("Movement " + (index + 1) + " must contain exactly nine denomination counts.");
    const counts = entry.counts.map(value => {
      const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
      if (!Number.isSafeInteger(number)) throw new Error("Denomination counts must be whole numbers; use a negative count for cash outflow.");
      return number;
    });
    const digital = typeof entry.digital === "number" ? entry.digital : typeof entry.digital === "string" && entry.digital.trim() ? Number(entry.digital) : NaN;
    if (!Number.isFinite(digital)) throw new Error("Digital amounts must be finite numbers.");
    const cashAmount = counts.reduce((sum, count, i) => sum + count * DENOMINATIONS[i], 0);
    if (!Number.isSafeInteger(cashAmount)) throw new Error("The calculated physical cash amount exceeds the safe integer range.");
    const amount = cashAmount + digital;
    const cents = amount * 100;
    const roundedCents = Math.round(cents);
    if (!Number.isSafeInteger(roundedCents) || Math.abs(cents - roundedCents) > 1e-7) throw new Error("The calculated movement amount must use whole cents within the safe precision range.");
    return { ...entry, account: entry.account.trim(), counts, digital, amount };
  });
  return { ...item, description: item.description.trim(), entries };
}
function validateBackup(data) {
  if (!data || typeof data !== "object" || Array.isArray(data) || data.app !== "Wallet Money Tracker" || data.version !== 1 || !Array.isArray(data.transactions)) {
    throw new Error("This is not a supported Wallet Money Tracker version 1 backup.");
  }
  const seen = new Set();
  const records = data.transactions.map(validateTransactionRecord);
  for (const record of records) {
    if (seen.has(record.id)) throw new Error("The backup contains duplicate transaction ids.");
    seen.add(record.id);
  }
  return records;
}
function stableSerialize(value) {
  if (Array.isArray(value)) return "[" + value.map(stableSerialize).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableSerialize(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
function planBackupRestore(existing, incoming) {
  const byId = new Map(existing.map(item => [item.id, item]));
  const toAdd = [];
  let skipped = 0;
  for (const record of incoming) {
    const current = byId.get(record.id);
    if (current && stableSerialize(current) !== stableSerialize(record)) {
      throw new Error("Backup id conflict for “" + record.id + "”. No data was changed.");
    }
    if (current) skipped++;
    else toAdd.push(record);
  }
  return { toAdd, skipped };
}
async function restoreBackupFile(file) {
  const data = JSON.parse(await file.text());
  const records = validateBackup(data);
  const existing = await getAllTransactions();
  const importComplete = await getMeta("legacyImportComplete");
  const hasHistoricalData = existing.some(record => record.imported) || records.some(record => record.imported);
  const plan = planBackupRestore(existing, records);
  const added = plan.toAdd.length;
  if (!confirm("Backup contains " + records.length + " transactions. " + added + " will be added; " + (records.length - added) + " matching records will be skipped. Continue?")) return;
  await new Promise((resolve, reject) => {
    const tx = db.transaction([STORE, META], "readwrite");
    const store = tx.objectStore(STORE);
    plan.toAdd.forEach(record => store.add(record));
    if (importComplete || hasHistoricalData) {
      tx.objectStore(META).put({ key: "legacyImportComplete", value: importComplete || { restoredAt: new Date().toISOString(), count: existing.length + added, source: "JSON backup restore" } });
    }
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("Restore transaction failed."));
    tx.onabort = () => reject(tx.error || new Error("Restore was interrupted."));
  });
  needsLegacyImport = !(importComplete || hasHistoricalData);
  transactions = sortTransactions(await getAllTransactions());
  render();
  toast(added + " transaction(s) restored");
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
    const previousByPartition = new Map();
    current.entries.forEach(entry => {
      if (!previousByPartition.has(entry.account)) previousByPartition.set(entry.account, []);
      previousByPartition.get(entry.account).push(entry);
    });
    const entries = [...$("editMovementRows").querySelectorAll(".movement-card")].map(readMovement).map(entry => {
      if (!entry.account) throw new Error("Every movement needs a partition name.");
      const previous = previousByPartition.get(entry.account)?.shift();
      return previous ? { ...previous, ...entry } : entry;
    });
    const updated = validateTransactionRecord({ ...current, description: $("editDescription").value, date: $("editDate").value, entries });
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
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).add(item);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("Could not restore transaction."));
    tx.onabort = () => reject(tx.error || new Error("Undo was interrupted."));
  });
  transactions.push(item);
  transactions = sortTransactions(transactions);
  render();
  toast("Transaction restored");
}
async function deleteTransaction(id) {
  const item = transactions.find(record => record.id === id);
  if (!item || !confirm("Delete “" + item.description + "”? You can undo this for a few seconds.")) return;
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error("Could not delete transaction."));
    tx.onabort = () => reject(tx.error || new Error("Deleting transaction was interrupted."));
  });
  transactions = transactions.filter(record => record.id !== id);
  render();
  toast("Transaction deleted", { label: "Undo", run: () => restoreDeletedTransaction(item) });
}

function buildDigitalTransfer(source, destination, amount) {
  const from = String(source ?? "").trim();
  const to = String(destination ?? "").trim();
  const value = typeof amount === "number" ? amount : Number(String(amount ?? "").trim());
  if (!from || !to) throw new Error("Choose both a source and destination partition.");
  if (from.toLocaleLowerCase() === to.toLocaleLowerCase()) throw new Error("Source and destination must be different partitions.");
  if (!Number.isFinite(value) || value <= 0) throw new Error("Enter a transfer amount greater than zero.");
  const counts = Array(DENOMINATIONS.length).fill(0);
  return [
    { account: from, counts: [...counts], digital: -value, amount: -value },
    { account: to, counts: [...counts], digital: value, amount: value }
  ];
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
    const item = validateTransactionRecord({ id: "local-" + crypto.randomUUID(), date: $("dateInput").value, description, entries: movements, imported: false, createdAt: new Date().toISOString() });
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
    db = await openDatabase();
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
if (typeof module !== "undefined" && module.exports) module.exports = { validateBackup, validateTransactionRecord, entryAmount, transactionNet, planBackupRestore, parseLegacyTSV, localDateString, getAccountComposition, getTotalComposition, getRecentDescriptions, transactionDateKey, matchesDateRange, buildDigitalTransfer, calculateCashReconciliation, inferMovementMode };
if (typeof document !== "undefined") init();