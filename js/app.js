const DB_NAME = "wallet-money-tracker";
const DB_VERSION = 1;
const STORE = "transactions";
const META = "metadata";
const DENOMINATIONS = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
const $ = (id) => document.getElementById(id);
let db;
let transactions = [];
let selectedAccount = "all";
let toastTimer;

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
function saveTransaction(item) {
  return new Promise((resolve, reject) => {
    const request = transaction(STORE, "readwrite").put(item);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
}
function moneyNumber(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw === "—" || raw === "-") return 0;
  const cleaned = raw.replace(/[₱,\s]/g, "");
  const negative = /\(.*\)/.test(cleaned);
  const number = Number(cleaned.replace(/[()]/g, ""));
  return Number.isFinite(number) ? (negative ? -Math.abs(number) : number) : 0;
}
function numeric(value) {
  const n = Number(String(value ?? "").trim());
  return Number.isFinite(n) ? n : 0;
}
function parseLegacyTSV(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const result = [];
  let currentDate = "";
  let current = null;
  let sequence = 0;
  for (let i = 2; i < lines.length; i++) {
    const columns = lines[i].split("\t");
    while (columns.length < 15) columns.push("");
    if (columns[0].trim()) currentDate = columns[0].trim();
    const description = columns[1].trim();
    const rawAccount = columns[2].trim();
    // The source formula assigns a blank partition to the description itself.
    // Keep that behavior so uncategorized source rows are not silently lost.
    const account = rawAccount || (description ? description : "");
    if (!description && !account) continue;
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
    if (!current || !account) continue;
    const counts = DENOMINATIONS.map((_, index) => numeric(columns[3 + index]));
    const digital = moneyNumber(columns[12]);
    const calculated = counts.reduce((sum, count, index) => sum + count * DENOMINATIONS[index], 0) + digital;
    const sourceAmount = moneyNumber(columns[13]);
    // A zero-value exchange can still change the physical denomination mix.
    if (!counts.some(count => count !== 0) && digital === 0 && sourceAmount === 0) continue;
    current.entries.push({
      account,
      counts,
      digital,
      amount: calculated,
      sourceAmount
    });
  }
  return result.filter(item => item.entries.length > 0);
}
function entryAmount(entry) {
  const counts = Array.isArray(entry.counts) ? entry.counts : [];
  return counts.reduce((sum, count, index) => sum + numeric(count) * DENOMINATIONS[index], 0) + numeric(entry.digital);
}
function transactionNet(item) {
  // The sheet's Net Amount sums the Amount column, which is blank for source
  // rows whose partition cell is blank even though their denomination counts
  // still contribute to that named partition's running balance.
  return item.entries.reduce((sum, entry) => {
    const amount = item.imported && Number.isFinite(entry.sourceAmount)
      ? entry.sourceAmount
      : entryAmount(entry);
    return sum + amount;
  }, 0);
}
let needsLegacyImport = false;
async function importLegacyIfNeeded() {
  needsLegacyImport = !(await getMeta("legacyImportComplete"));
}
async function importLegacyFile(file) {
  if (!file) return;
  const parsed = parseLegacyTSV(await file.text());
  if (!parsed.length) throw new Error("No transaction rows could be read from that file.");
  const storeTx = db.transaction(STORE, "readwrite");
  const objectStore = storeTx.objectStore(STORE);
  parsed.forEach(item => objectStore.put(item));
  await new Promise((resolve, reject) => {
    storeTx.oncomplete = resolve;
    storeTx.onerror = () => reject(storeTx.error);
    storeTx.onabort = () => reject(storeTx.error || new Error("Import was interrupted."));
  });
  await setMeta("legacyImportComplete", { importedAt: new Date().toISOString(), count: parsed.length, source: file.name || "local spreadsheet export" });
  needsLegacyImport = false;
  transactions = await getAllTransactions();
  render();
  toast(parsed.length.toLocaleString() + " historical transactions imported");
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
function getBalances() {
  const balances = {};
  transactions.forEach(item => item.entries.forEach(entry => {
    balances[entry.account] = (balances[entry.account] || 0) + entryAmount(entry);
  }));
  return balances;
}
function renderAccountCard(name, amount) {
  return '<article class="account-card"><div class="account-name">' + escapeHTML(name) + '</div><div class="account-balance">' + formatMoney(amount) + '</div><div class="account-meta">Calculated balance</div></article>';
}
function renderTransaction(item) {
  const net = transactionNet(item);
  const accounts = [...new Set(item.entries.map(entry => entry.account))];
  const detail = accounts.join(" · ") || "No account";
  const symbol = net > 0 ? "↗" : net < 0 ? "↘" : "⇄";
  return '<article class="transaction-item"><div class="transaction-icon">' + symbol + '</div><div class="transaction-main"><div class="transaction-description">' + escapeHTML(item.description) + '</div><div class="transaction-meta">' + escapeHTML(item.date) + ' · ' + escapeHTML(detail) + '</div></div><div class="transaction-amount ' + (net > 0 ? "positive" : net < 0 ? "negative" : "") + '">' + signedMoney(net) + '</div></article>';
}
function render() {
  $("legacyImportPanel").hidden = !needsLegacyImport;
  const balances = getBalances();
  const accountNames = Object.keys(balances).sort((a, b) => a.localeCompare(b));
  const total = Object.values(balances).reduce((sum, value) => sum + value, 0);
  $("totalBalance").textContent = formatMoney(total);
  $("accountCount").textContent = accountNames.length + (accountNames.length === 1 ? " account" : " accounts");
  $("transactionCount").textContent = transactions.length.toLocaleString() + " transactions";
  $("accountGrid").innerHTML = accountNames.length ? accountNames.map(name => renderAccountCard(name, balances[name])).join("") : '<div class="empty-state">No accounts yet.</div>';
  $("allAccounts").innerHTML = accountNames.length ? accountNames.map(name => '<div class="account-detail"><strong>' + escapeHTML(name) + '</strong><span>' + formatMoney(balances[name]) + '</span></div>').join("") : '<div class="empty-state">No accounts yet.</div>';
  const recent = [...transactions].reverse().slice(0, 6);
  $("recentTransactions").innerHTML = recent.length ? recent.map(renderTransaction).join("") : '<div class="empty-state">Your recent activity will appear here.</div>';
  renderLedger();
  updateAccountOptions(accountNames);
}
function renderLedger() {
  const query = $("searchInput").value.trim().toLowerCase();
  const filtered = [...transactions].reverse().filter(item => {
    const accountMatch = selectedAccount === "all" || item.entries.some(entry => entry.account === selectedAccount);
    const textMatch = !query || item.description.toLowerCase().includes(query) || item.entries.some(entry => entry.account.toLowerCase().includes(query));
    return accountMatch && textMatch;
  });
  $("ledgerSummary").textContent = filtered.length.toLocaleString() + " transactions shown";
  $("ledgerTransactions").innerHTML = filtered.length ? filtered.map(renderTransaction).join("") : '<div class="empty-state">No matching transactions.</div>';
}
function updateAccountOptions(names) {
  const suggestions = $("accountNameList");
  if (suggestions) suggestions.innerHTML = names.map(name => '<option value="' + escapeHTML(name) + '"></option>').join("");
  const filter = $("accountFilters");
  const current = selectedAccount;
  filter.innerHTML = '<button class="filter-chip ' + (current === "all" ? "selected" : "") + '" data-account="all">All accounts</button>' + names.map(name => '<button class="filter-chip ' + (current === name ? "selected" : "") + '" data-account="' + escapeHTML(name) + '">' + escapeHTML(name) + '</button>').join("");
  filter.querySelectorAll("[data-account]").forEach(button => button.addEventListener("click", () => {
    selectedAccount = button.dataset.account;
    renderLedger();
    updateAccountOptions(names);
  }));
}
function showScreen(screenId) {
  document.querySelectorAll(".screen").forEach(screen => screen.classList.toggle("active", screen.id === screenId));
  document.querySelectorAll(".nav-item").forEach(button => button.classList.toggle("active", button.dataset.screen === screenId));
  if (screenId === "addScreen" && !$("dateInput").value) $("dateInput").value = new Date().toISOString().slice(0, 10);
  window.scrollTo({ top: 0, behavior: "smooth" });
}
function toast(message) {
  const element = $("toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove("show"), 2300);
}
function movementTemplate(account = "") {
  const denominationFields = DENOMINATIONS.map(value => '<label class="denom-field">₱' + value + '<input type="number" step="1" inputmode="numeric" data-denom="' + value + '" value="0"></label>').join("");
  return '<div class="movement-card"><div class="movement-top"><input class="account-input" list="accountNameList" value="' + escapeHTML(account) + '" aria-label="Account name" placeholder="Account name"><button class="remove-movement" type="button" aria-label="Remove account movement">×</button></div><div class="movement-amount">Movement: <span class="movement-value">₱0.00</span></div><label class="denom-field">Digital amount (₱)<input class="digital-input" type="number" step="0.01" inputmode="decimal" value="0"></label><details class="denom-details"><summary>Physical cash denominations</summary><div class="denom-grid">' + denominationFields + '</div></details></div>';
}
function addMovementRow(account) {
  const container = document.createElement("div");
  container.innerHTML = movementTemplate(account);
  const card = container.firstElementChild;
  card.querySelector(".remove-movement").addEventListener("click", () => {
    if ($("movementRows").children.length > 1) { card.remove(); updateEntryTotal(); }
  });
  card.querySelectorAll("input").forEach(input => input.addEventListener("input", updateEntryTotal));
  $("movementRows").appendChild(card);
  updateEntryTotal();
}
function readMovement(card) {
  const counts = DENOMINATIONS.map(value => numeric(card.querySelector('[data-denom="' + value + '"]').value));
  const digital = numeric(card.querySelector(".digital-input").value);
  return { account: card.querySelector(".account-input").value.trim(), counts, digital, amount: counts.reduce((sum, count, index) => sum + count * DENOMINATIONS[index], 0) + digital };
}
function updateEntryTotal() {
  const movements = [...$("movementRows").querySelectorAll(".movement-card")];
  let total = 0;
  movements.forEach(card => {
    const entry = readMovement(card);
    total += entry.amount;
    card.querySelector(".movement-value").textContent = formatMoney(entry.amount);
  });
  $("entryNet").textContent = formatMoney(total);
}
async function exportBackup() {
  const backup = { app: "Wallet Money Tracker", version: 1, exportedAt: new Date().toISOString(), transactions };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "wallet-money-tracker-backup.json";
  link.click();
  URL.revokeObjectURL(url);
  toast("Backup exported");
}
async function submitTransaction(event) {
  event.preventDefault();
  const description = $("descriptionInput").value.trim();
  const movements = [...$("movementRows").querySelectorAll(".movement-card")].map(readMovement);
  if (!description) return;
  if (movements.some(entry => !entry.account)) { $("formError").textContent = "Every movement needs an account name."; return; }
  if (movements.every(entry => entry.amount === 0)) { $("formError").textContent = "Enter a cash denomination or digital amount."; return; }
  const item = { id: "local-" + crypto.randomUUID(), date: $("dateInput").value, description, entries: movements, imported: false, createdAt: new Date().toISOString() };
  try {
    await saveTransaction(item);
    transactions.push(item);
    $("transactionForm").reset();
    $("movementRows").innerHTML = "";
    addMovementRow("");
    $("dateInput").value = new Date().toISOString().slice(0, 10);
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
    transactions.sort((a, b) => {
      // Imported rows retain spreadsheet order (numeric source row, not lexical ID).
      if (Number.isFinite(a.sourceRow) && Number.isFinite(b.sourceRow)) return a.sourceRow - b.sourceRow;
      if (Number.isFinite(a.sourceRow)) return -1;
      if (Number.isFinite(b.sourceRow)) return 1;
      return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
    });
    render();
    addMovementRow("");
    $("dateInput").value = new Date().toISOString().slice(0, 10);
    document.querySelectorAll("[data-screen]").forEach(button => button.addEventListener("click", () => showScreen(button.dataset.screen)));
    $("legacyImportButton").addEventListener("click", () => $("legacyImportFile").click());
    $("legacyImportFile").addEventListener("change", async event => {
      const file = event.target.files?.[0];
      if (!file) return;
      try { await importLegacyFile(file); }
      catch (error) { alert("Import failed: " + error.message); }
      finally { event.target.value = ""; }
    });
    $("searchInput").addEventListener("input", renderLedger);
    $("addMovementButton").addEventListener("click", () => addMovementRow(""));
    $("transactionForm").addEventListener("submit", submitTransaction);
    $("backupButton").addEventListener("click", exportBackup);
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("./service-worker.js").catch(() => {});
  } catch (error) {
    $("accountGrid").innerHTML = '<div class="empty-state">Unable to load your tracker: ' + escapeHTML(error.message) + '</div>';
    $("totalBalance").textContent = "Unavailable";
    console.error(error);
  }
}
init();