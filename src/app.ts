/// <reference path="../types/app-globals.d.ts" />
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
  : { showScreen: () => {}, toast: () => {}, installEdgeNavigation: () => {} };
const reconciliationControllerFunctions = globalThis.WalletReconciliationController;
if (typeof module !== "undefined" && module.exports) require("./transaction-controller.js");
const transactionControllerFunctions = globalThis.WalletTransactionController;
const partitionManagementControllerFunctions = globalThis.WalletPartitionManagementController;
const historyNavigationControllerFunctions = globalThis.WalletHistoryNavigationController;
const ledgerQueryControllerFunctions = globalThis.WalletLedgerQueryController;
const DENOMINATIONS = [1000, 500, 200, 100, 50, 20, 10, 5, 1] as const;
const $ = (id: string): AppElement => {
  const element = document.getElementById(id);
  if (!element) throw new Error("Required app element is missing: " + id);
  return element as AppElement;
};
let transactions: AppTransaction[] = [];
let recentTransactions: AppTransaction[] = [];
let partitionTransactions: AppTransaction[] = [];
let accountSummaries: WalletStorage.AccountSummary[] = [];
let partitionRegistry: WalletStorage.PartitionRecord[] = [];
let partitionLastActivity = new Map<string, string>();
let totalTransactionCount = 0;
let selectedAccount = "all";
let ledgerLimit = 50;
let ledgerRenderRevision = 0;
let editingTransactionId: string | null = null;
let selectedPartition: string | null = null;
interface GoalReminderCandidate {
  account: string;
  displayName: string;
  goal: WalletStorage.PartitionGoalConfig;
  plan: ReturnType<typeof domainFunctions.calculateGoalRecovery>;
}
let goalReminderCandidates: GoalReminderCandidate[] = [];

function getAllTransactions(): Promise<AppTransaction[]> {
  return storageFunctions.getAllTransactions();
}
function sortTransactions(records: AppTransaction[]): AppTransaction[] {
  return domainFunctions.sortTransactions(records);
}
function saveTransaction(item: AppTransaction, goalUpdates: Array<{ account: string; goal: WalletStorage.PartitionGoalConfig | null }> = []): Promise<void> {
  return storageFunctions.saveTransaction(item, goalUpdates);
}
function moneyNumber(value: unknown): number {
  return domainFunctions.moneyNumber(value);
}
function numeric(value: unknown): number {
  return domainFunctions.numeric(value);
}


function entryAmount(entry: AppMovement): number {
  return domainFunctions.entryAmount(entry, DENOMINATIONS);
}
function transactionNet(item: AppTransaction): number {
  return domainFunctions.transactionNet(item, DENOMINATIONS);
}
function validatePartitionMovements(entries: readonly AppMovement[]): void {
  const registry = new Map(partitionRegistry.map(partition => [partition.account, partition]));
  for (const entry of entries) {
    const account = canonicalPartitionKey(entry.account);
    if (!account) throw new Error("Every movement needs a partition name.");
    const partition = registry.get(account);
    if (!partition) throw new Error("Create this partition first and choose its type.");
    domainFunctions.validateMovementType(partition.type, entry);
  }
}
function withoutPartitionType(entry: AppMovement): AppMovement {
  const { partitionType, ...movement } = entry;
  return movement;
}
async function ensurePartitionRegistry(entries: readonly AppMovement[]): Promise<void> {
  const seen = new Set();
  for (const entry of entries) {
    const account = canonicalPartitionKey(entry.account);
    if (!account || seen.has(account)) continue;
    seen.add(account);
    let partition = partitionRegistry.find(item => item.account === account);
    if (!partition) {
      const requestedType = entry.partitionType;
      const type = requestedType === "physical" || requestedType === "digital" || requestedType === "mixed"
        ? requestedType
        : "physical";
      partition = await storageFunctions.createPartition(entry.displayName || entry.account, type);
      partitionRegistry = [...partitionRegistry, partition];
    }
    domainFunctions.validateMovementType(partition.type, entry);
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
  buildDigitalTransfer: (source, destination, amount) => buildDigitalTransfer(source, destination, amount),
  hasMonetaryValues: movements => movements.some(movement => {
    const numeric = (value: unknown): number => Number.isFinite(Number(value)) ? Number(value) : 0;
    return numeric(movement.digital) !== 0 || movement.counts.some(count => numeric(count) !== 0);
  }),
  getTransaction: async id => (await storageFunctions.getTransaction<AppTransaction>(id)) ?? null,
  saveTransaction,
  deleteTransaction: id => storageFunctions.deleteTransaction(id),
  restoreDeletedTransaction: item => storageFunctions.restoreDeletedTransaction(item),
  refreshState,
  confirm: message => window.confirm(message),
  now: () => new Date().toISOString(),
  createId: () => "local-" + crypto.randomUUID()
});
function localDateString(date: Date = new Date()): string {
  return domainFunctions.localDateString(date);
}
function transactionDateKey(value: unknown): string {
  return domainFunctions.transactionDateKey(value);
}
function syncDateDisplay(id: string): void {
  const input = document.getElementById(id);
  if (!(input instanceof HTMLInputElement)) return;
  const display = document.querySelector<HTMLElement>('[data-date-display-for="' + id + '"]');
  if (!display) return;
  if (!input.value) { display.textContent = "Choose date"; return; }
  const date = new Date(input.value + "T12:00:00");
  display.textContent = Number.isNaN(date.getTime()) ? "Choose date" : new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(date);
}
function formatDateHeading(key: string): string {
  if (!key) return "Date unavailable";
  const date = new Date(key + "T12:00:00");
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return escapeHTML(date.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" }));
}
function matchesDateRange(value: unknown, start = "", end = ""): boolean {
  return domainFunctions.matchesDateRange(value, start, end);
}
function formatMoney(value: number): string {
  return domainFunctions.formatMoney(value);
}
function signedMoney(value: number): string {
  return domainFunctions.signedMoney(value);
}
function escapeHTML(value: unknown): string {
  return domainFunctions.escapeHTML(value);
}
function getAccountComposition(records: AppTransaction[]): Record<string, WalletDomain.AccountComposition>;
function getAccountComposition(): Record<string, WalletApp.AccountComposition>;
function getAccountComposition(records?: AppTransaction[]): Record<string, WalletDomain.AccountComposition> | Record<string, WalletApp.AccountComposition> {
  if (Array.isArray(records)) return domainFunctions.getAccountComposition(records, DENOMINATIONS);
  const registry = new Map(partitionRegistry.map(partition => [partition.account, partition]));
  const composition = new Map(accountSummaries.map(summary => {
    const counts = Array.from({ length: 9 }, (_, index) => numeric(summary.counts?.[index]));
    const cash = counts.reduce((sum, count, index) => sum + count * (DENOMINATIONS[index] ?? 0), 0);
    const digital = numeric(summary.digitalCents) / 100;
    const partition = registry.get(summary.account);
    return [summary.account, {
      displayName: summary.displayName || partition?.displayName || summary.account,
      counts, cash, digital, total: cash + digital,
      transactionCount: summary.transactionCount,
      lastActivityAt: partitionLastActivity.get(summary.account) || "",
      type: partition?.type || "physical",
      isHidden: partition?.isHidden === true,
      isRetired: partition?.isRetired === true,
      goal: partition?.goal
    }];
  }));
  for (const partition of partitionRegistry) {
    if (composition.has(partition.account)) continue;
    composition.set(partition.account, {
      displayName: partition.displayName || partition.account,
      counts: Array(DENOMINATIONS.length).fill(0),
      cash: 0, digital: 0, total: 0, transactionCount: 0,
      lastActivityAt: partitionLastActivity.get(partition.account) || "",
      type: partition.type, isHidden: partition.isHidden === true,
      isRetired: partition.isRetired === true,
      goal: partition.goal
    });
  }
  return Object.fromEntries(composition);
}
function getTotalComposition(records: AppTransaction[]): WalletDomain.TotalComposition;
function getTotalComposition(): WalletApp.TotalComposition;
function getTotalComposition(records?: AppTransaction[]): WalletDomain.TotalComposition | WalletApp.TotalComposition {
  if (Array.isArray(records)) return domainFunctions.getTotalComposition(records, DENOMINATIONS);
  const accounts = Object.values(getAccountComposition());
  const counts = DENOMINATIONS.map((_, index) => accounts.reduce((sum, account) => sum + (account.counts[index] ?? 0), 0));
  const cash = accounts.reduce((sum, account) => sum + account.cash, 0);
  const digital = accounts.reduce((sum, account) => sum + account.digital, 0);
  return { counts, cash, digital, total: cash + digital };
}
function getRecentDescriptions(records?: AppTransaction[], limit = 8): string[] {
  return domainFunctions.getRecentDescriptions(Array.isArray(records) ? records : recentTransactions, limit);
}
function renderDescriptionSuggestions(): void {
  $("descriptionSuggestions").innerHTML = viewFunctions.renderDescriptionSuggestions(getRecentDescriptions(), escapeHTML);
}
function getBalances(): Record<string, number> {
  return Object.fromEntries(Object.entries(getAccountComposition()).map(([name, account]) => [name, account.total]));
}
function calculateCashReconciliation(expectedCounts: unknown, countedCounts: unknown): WalletDomain.CashReconciliation {
  return domainFunctions.calculateCashReconciliation(expectedCounts, countedCounts, DENOMINATIONS);
}
function renderAccountDetail(name: string, account: WalletApp.AccountComposition): string {
  return viewFunctions.renderAccountDetail(name, account, { escapeHTML, formatMoney });
}
function renderAccountCard(name: string, account: WalletApp.AccountComposition): string {
  return viewFunctions.renderAccountCard(name, account, { escapeHTML, formatMoney });
}
function renderPartitionActivity(item: AppTransaction, accountKey: string): string {
  return viewFunctions.renderPartitionActivity(item, accountKey, {
    denominations: DENOMINATIONS, escapeHTML, signedMoney, entryAmount, numeric
  });
}
function renderPartitionDetail(): void {
  const account = selectedPartition ? getAccountComposition()[selectedPartition] || null : null;
  const model = viewFunctions.buildPartitionDetailView(selectedPartition || "", account, partitionTransactions, {
    denominations: DENOMINATIONS,
    formatMoney,
    renderPartitionActivity
  });
  $('partitionDetailName').textContent = model.name;
  $('partitionTypeBadge').textContent = ({ physical: "Physical", digital: "Digital", mixed: "Mixed" })[account?.type || "physical"] + " partition" + (account?.goal ? " · Goal" : "");
  $('partitionVisibilityLabel').textContent = [account?.isRetired ? "Retired" : "", account?.isHidden ? "Hidden from overview" : ""].filter(Boolean).join(" · ");
  $('partitionDetailBalance').textContent = model.balance;
  $('partitionCashBalance').textContent = model.cashBalance;
  $('partitionDigitalBalance').textContent = model.digitalBalance;
  $('partitionDenominations').innerHTML = model.denominationsHTML;
  $('partitionActivity').innerHTML = model.activityHTML;
  $('partitionSeeAll').hidden = model.seeAllHidden;
  const goalPanel = $('partitionGoalDetail');
  if (!account?.goal) {
    goalPanel.hidden = true;
    goalPanel.innerHTML = "";
  } else {
    const goal = account.goal;
    const savedCents = Math.max(0, Math.round(account.total * 100));
    const percent = Math.min(100, Math.round(savedCents / goal.targetCents * 100));
    goalPanel.hidden = false;
    goalPanel.innerHTML = '<div class="partition-goal-detail-head"><strong>Savings goal</strong><span>' + (goal.paused ? "Paused" : savedCents >= goal.targetCents ? "Complete" : "Active") + '</span></div><div class="goal-progress-track" role="progressbar" aria-label="Savings goal progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + percent + '"><span style="width:' + percent + '%"></span></div><p>' + formatMoney(savedCents / 100) + ' of ' + formatMoney(goal.targetCents / 100) + ' · ' + percent + '%</p>' + (account.isRetired || savedCents >= goal.targetCents ? "" : '<button type="button" class="secondary-button goal-pause-button" data-toggle-goal-pause="' + escapeHTML(selectedPartition || "") + '">' + (goal.paused ? "Resume goal" : "Pause goal") + '</button>');
  }
}
function renderTransaction(item: AppTransaction, actions = false): string {
  return viewFunctions.renderTransaction(item, actions, {
    denominations: DENOMINATIONS, escapeHTML, signedMoney, entryAmount,
    transactionNet, inferMovementMode, formatDateHeading, transactionDateKey
  });
}
function renderPartitionManager(): void {
  const list = $("partitionManagerList");
  if (!list) return;
  const composition = getAccountComposition();
  if (!partitionRegistry.length) {
    list.innerHTML = '<div class="empty-state">No partitions yet. Create one below.</div>';
    return;
  }
  list.innerHTML = sortedActivePartitions().concat(partitionRegistry.filter(partition => partition.isRetired)).map(partition => {
    const account = composition[partition.account] || { total: 0, transactionCount: 0, counts: [], digital: 0 };
    
    const inactive = Number(account.transactionCount) > 1 && account.counts.every(count => Number(count) === 0) && Number(account.digital) === 0;
    const status = (partition.goal ? "Goal · " : "") + (partition.isRetired
      ? "Retired" + (partition.isHidden ? " · Hidden" : "")
      : partition.isHidden ? "Hidden" : inactive ? "Inactive / history" : Number(account.transactionCount) > 0 ? "Active" : "Empty");
    const hasPosition = (account.counts || []).some(count => Number(count) !== 0) || Number(account.digital) !== 0;
    const typeOptions = [["physical", "Physical"], ["digital", "Digital"], ["mixed", "Mixed"]]
      .map(([value, label]) => '<option value="' + value + '"' + (partition.type === value ? " selected" : "") + '>' + label + '</option>').join("");
    const lifecycleAction = partition.isRetired
      ? '<button type="button" class="text-button partition-retire-button" data-reactivate-partition="' + escapeHTML(partition.account) + '" aria-label="Reactivate ' + escapeHTML(partition.displayName) + '">Reactivate</button>'
      : '<button type="button" class="text-button partition-retire-button" data-retire-partition="' + escapeHTML(partition.account) + '" aria-label="Retire ' + escapeHTML(partition.displayName) + '"' + (hasPosition ? ' disabled title="Move the remaining balance to zero before retiring."' : '') + '>Retire</button>' + (hasPosition ? '<small class="partition-retire-note">Move balance to zero first</small>' : '');
    return '<article class="partition-manager-row"><div class="partition-manager-copy"><strong>' + escapeHTML(partition.displayName) + '</strong><small>' + status + ' · ' + formatMoney(account.total || 0) + '</small></div><label class="partition-manager-type">Type<select data-partition-type="' + escapeHTML(partition.account) + '">' + typeOptions + '</select></label><button type="button" class="text-button partition-visibility-button" data-toggle-partition-hidden="' + escapeHTML(partition.account) + '">' + (partition.isHidden ? "Show" : "Hide") + '</button><div class="partition-lifecycle-actions">' + lifecycleAction + '</div></article>';
  }).join("");
}
function openPartitionManager(): void {
  $("partitionManagerError").textContent = "";
  renderPartitionManager();
  $("partitionManagerDialog").showModal();
  $("newPartitionName").focus();
}
function partitionManagementDependencies(): WalletPartitionManagementController.Dependencies {
  return {
    getPartitions: () => sortedActivePartitions(),
    createPartition: (name, type) => storageFunctions.createPartition(name, type),
    updatePartition: (account, changes) => storageFunctions.updatePartition(account, changes),
    refreshState,
    toast,
    setError: message => { $("partitionManagerError").textContent = message; },
    clearNewPartitionName: () => { $("newPartitionName").value = ""; },
    focusNewPartitionName: () => { $("newPartitionName").focus(); }
  };
}
async function createManagedPartition(): Promise<void> {
  await partitionManagementControllerFunctions.createManagedPartition(
    $("newPartitionName").value,
    $("newPartitionType").value,
    partitionManagementDependencies()
  );
}
async function updateManagedPartitionType(select: HTMLSelectElement): Promise<void> {
  await partitionManagementControllerFunctions.updateManagedPartitionType(
    select.dataset.partitionType || "",
    select.value,
    select,
    partitionManagementDependencies()
  );
}
async function toggleManagedPartitionVisibility(button: HTMLButtonElement): Promise<void> {
  await partitionManagementControllerFunctions.toggleManagedPartitionVisibility(
    button.dataset.togglePartitionHidden || "",
    partitionManagementDependencies()
  );
}
async function retireManagedPartition(button: HTMLButtonElement): Promise<void> {
  const account = button.dataset.retirePartition;
  if (!account) return;
  if (!partitionRegistry.some(item => item.account === account)) return;
  $("partitionManagerError").textContent = "";
  try {
    await storageFunctions.retirePartition(account);
    await refreshState();
    toast("Partition retired");
  } catch (failure) {
    $("partitionManagerError").textContent = (failure instanceof Error ? failure.message : String(failure)) || "Move the remaining cash and digital balance to zero before retiring this partition.";
  }
}
async function reactivateManagedPartition(button: HTMLButtonElement): Promise<void> {
  const account = button.dataset.reactivatePartition;
  if (!account) return;
  if (!partitionRegistry.some(item => item.account === account)) return;
  $("partitionManagerError").textContent = "";
  try {
    await storageFunctions.reactivatePartition(account);
    await refreshState();
    toast("Partition reactivated");
  } catch (failure) {
    $("partitionManagerError").textContent = failure instanceof Error ? failure.message : String(failure);
  }
}
function render(): void {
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
  renderGoalReminder();
  renderDescriptionSuggestions();
  $("recentTransactions").innerHTML = model.recentTransactionsHTML;
  updateAccountOptions(model.accountFilters);
  if ($("partitionManagerDialog")?.open) renderPartitionManager();
}
async function refreshGoalReminderCandidates(): Promise<void> {
  const candidates: GoalReminderCandidate[] = [];
  const today = localDateString();
  for (const partition of partitionRegistry) {
    const goal = partition.goal;
    if (!goal || partition.isRetired || goal.paused || goal.schedule.frequency === "none") continue;
    const summary = accountSummaries.find(item => item.account === partition.account);
    const savedCents = Math.max(0, Math.round((summary?.counts || []).reduce((sum, count, index) => sum + Number(count || 0) * DENOMINATIONS[index]! * 100, 0) + Number(summary?.digitalCents || 0)));
    if (savedCents >= goal.targetCents) continue;
    const occurrences = domainFunctions.goalOccurrenceDates(goal.createdDate, goal.targetDate, goal.schedule);
    if (!occurrences.length) continue;
    const result = await storageFunctions.getTransactionsByDateRange<AppTransaction>(goal.createdDate, goal.targetDate, partition.account, 100000);
    const paid = new Set<string>();
    const records = [...result.records].sort((a, b) => transactionDateKey(a.date).localeCompare(transactionDateKey(b.date)));
    for (const transaction of records) {
      const date = transactionDateKey(transaction.date);
      if (!date || !transaction.entries.some(entry => canonicalPartitionKey(entry.account) === partition.account && entryAmount(entry) > 0)) continue;
      const occurrence = occurrences.find(value => value <= date && !paid.has(value)) || occurrences.find(value => !paid.has(value));
      if (occurrence) paid.add(occurrence);
    }
    const plan = domainFunctions.calculateGoalRecovery(goal.targetCents, savedCents, occurrences, paid, today, goal.preferredCents || 0);
    if (plan.dueDates.length) candidates.push({ account: partition.account, displayName: partition.displayName, goal, plan });
  }
  goalReminderCandidates = candidates.sort((a, b) => (a.plan.dueDates[0] || "").localeCompare(b.plan.dueDates[0] || ""));
}
function renderGoalReminder(): void {
  const panel = $("goalReminder");
  const clock = new Date().toTimeString().slice(0, 5);
  const candidate = goalReminderCandidates.find(item => clock >= (item.goal.reminderTime || "09:00"));
  if (!candidate) {
    panel.hidden = true;
    panel.innerHTML = "";
    return;
  }
  const { missedDates, upcomingDates, perOccurrenceCents, nextCents, spreadCents, remainingCents } = candidate.plan;
  const money = (cents: number): string => formatMoney(cents / 100);
  const missed = missedDates.length;
  const advice = !upcomingDates.length
    ? "No top-ups are left before the target date. " + money(remainingCents) + " is still needed."
    : !missed
      ? "Today’s top-up is " + money(Math.min(remainingCents, perOccurrenceCents)) + "."
      : "You missed " + missed + (missed > 1 ? " top-ups" : " top-up") + ". You could add " + money(nextCents) + " on " + upcomingDates[0] + " to catch up, or " + money(spreadCents) + " on each of the " + upcomingDates.length + " remaining.";
  panel.hidden = false;
  panel.innerHTML = '<div class="goal-reminder-copy"><p class="eyebrow">GOAL TOP-UP</p><h2>' + escapeHTML(candidate.displayName) + '</h2><p>' + advice + '</p></div><button type="button" class="primary-button" data-goal-reminder-open="' + escapeHTML(candidate.account) + '">Add to goal</button>';
}
async function togglePartitionGoalPaused(account: string): Promise<void> {
  const partition = partitionRegistry.find(item => item.account === account);
  if (!partition?.goal || partition.isRetired) return;
  try {
    await storageFunctions.setPartitionGoal(account, { ...partition.goal, schedule: { ...partition.goal.schedule }, paused: !partition.goal.paused });
    await refreshState();
    toast(partition.goal.paused ? "Savings goal resumed" : "Savings goal paused");
  } catch (failure) {
    toast(failure instanceof Error ? failure.message : "Could not update savings goal");
  }
}
function openGoalReminder(account: string): void {
  const partition = partitionRegistry.find(item => item.account === account && !item.isRetired);
  if (!partition) return;
  showScreen("addScreen");
  const card = $("movementRows").querySelector<HTMLElement>(".movement-card");
  const select = card?.querySelector<HTMLSelectElement>(".account-input");
  if (select) {
    select.value = partition.displayName || partition.account;
    syncMovementPartitionType(card!);
  }
}
async function refreshState(): Promise<void> {
  const [summaries, partitions, recent, count, partitionRecent] = await Promise.all([
    storageFunctions.getAccountSummaries(),
    storageFunctions.getPartitions(),
    storageFunctions.getRecentTransactions<AppTransaction>(50),
    storageFunctions.getTransactionCount(),
    selectedPartition ? storageFunctions.getRecentTransactionsByAccount<AppTransaction>(selectedPartition, 20) : Promise.resolve<AppTransaction[]>([])
  ]);
  accountSummaries = summaries;
  partitionRegistry = partitions;
  await refreshGoalReminderCandidates();
  const activeWithHistory = partitions.filter(partition => !partition.isRetired &&
    Number(summaries.find(summary => summary.account === partition.account)?.transactionCount || 0) > 0);
  const latestActivity = await Promise.all(activeWithHistory.map(async partition => {
    const [latest] = await storageFunctions.getRecentTransactionsByAccount<AppTransaction>(partition.account, 1);
    return [partition.account, latest?.date || latest?.createdAt || ""] as const;
  }));
  partitionLastActivity = new Map(latestActivity);
  document.querySelectorAll<HTMLElement>(".movement-card").forEach(syncMovementPartitionType);
  recentTransactions = sortTransactions(recent);
  totalTransactionCount = count;
  partitionTransactions = sortTransactions(partitionRecent);
  transactions = recentTransactions.slice();
  render();
  await renderLedger();
}
async function renderLedger(): Promise<void> {
  const revision = ++ledgerRenderRevision;
  const query = $("searchInput").value.trim().toLowerCase();
  const startLabel = $("dateFromFilter").value;
  const endLabel = $("dateToFilter").value;
  const account = selectedAccount === "all" ? undefined : selectedAccount;
  const more = $("loadMoreTransactions");
  const outcome = await ledgerQueryControllerFunctions.queryLedger<AppTransaction>(
    { query, startLabel, endLabel, account, limit: ledgerLimit, revision },
    {
      toDateKey: transactionDateKey,
      searchTransactions: (text, limit, partition, start, end) =>
        storageFunctions.searchTransactions<AppTransaction>(text, limit, partition, start, end),
      getTransactionsByDateRange: (start, end, partition, limit) =>
        storageFunctions.getTransactionsByDateRange<AppTransaction>(start, end, partition, limit),
      getRecentTransactionsByAccount: (partition, limit) =>
        storageFunctions.getRecentTransactionsByAccount<AppTransaction>(partition, limit),
      getRecentTransactions: limit => storageFunctions.getRecentTransactions<AppTransaction>(limit),
      getAccountTransactionCount: partition =>
        getAccountComposition()[partition]?.transactionCount || 0,
      getTotalTransactionCount: () => totalTransactionCount
    }
  );
  if (!ledgerQueryControllerFunctions.isCurrentRevision(outcome, ledgerRenderRevision)) return;
  if (outcome.kind === "invalid-range") {
    transactions = [];
    $("ledgerSummary").textContent = "Invalid date range";
    $("ledgerTransactions").innerHTML = '<div class="empty-state">' + escapeHTML(outcome.message) + '</div>';
    if (more) more.hidden = true;
    return;
  }
  const result = { records: outcome.records, total: outcome.total };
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
function setHistoryRange(start: string, end: string, month: string, activePeriod: WalletHistoryNavigationController.HistoryPeriod | null, shouldRender = true): void {
  $("dateFromFilter").value = start;
  $("dateToFilter").value = end;
  syncDateDisplay("dateFromFilter");
  syncDateDisplay("dateToFilter");
  $("historyMonth").value = month || "";
  document.querySelectorAll<HTMLButtonElement>("[data-history-period]").forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.historyPeriod === (activePeriod === "day" ? "today" : activePeriod)));
  });
  ledgerLimit = 50;
  if (shouldRender) renderLedger();
}
function applyHistoryPeriod(period: WalletHistoryNavigationController.HistoryPeriod, shouldRender = true): void {
  const range = historyNavigationControllerFunctions.rangeForPeriod(period);
  setHistoryRange(range.start, range.end, range.month, range.activePeriod, shouldRender);
}
function applyHistoryMonth(value: string): void {
  const range = historyNavigationControllerFunctions.rangeForMonth(value);
  if (!range) return;
  setHistoryRange(range.start, range.end, range.month, range.activePeriod);
}
function shiftHistoryMonth(offset: number): void {
  const selected = historyNavigationControllerFunctions.shiftMonth($("historyMonth").value, offset);
  if (selected) applyHistoryMonth(selected);
}
function syncHistoryNavigationFromCustomRange(): void {
  const navigation = historyNavigationControllerFunctions.navigationFromCustomRange(
    $("dateFromFilter").value,
    $("dateToFilter").value
  );
  $("historyMonth").value = navigation.month;
  document.querySelectorAll("[data-history-period]").forEach(button => button.setAttribute("aria-pressed", "false"));
}
function updateAccountOptions(accounts: {account:string;displayName:string}[]): void {
  const filter = $("accountFilters");
  const current = selectedAccount;
  filter.innerHTML = viewFunctions.renderAccountFilters(accounts, current, escapeHTML);
  filter.querySelectorAll("[data-account]").forEach(button => button.addEventListener("click", () => {
    selectedAccount = button.dataset.account || "all";
    renderLedger();
    updateAccountOptions(accounts);
  }));
}
async function openPartitionDetail(name: string): Promise<void> {
  const accountKey = domainFunctions.canonicalPartitionKey(name);
  if (!Object.prototype.hasOwnProperty.call(getAccountComposition(), accountKey)) return;
  selectedPartition = accountKey;
  partitionTransactions = sortTransactions(await storageFunctions.getRecentTransactionsByAccount(accountKey, 20));
  renderPartitionDetail();
  showScreen("partitionDetailScreen");
}
const screenHistory = ["dashboardScreen"];
let restoringScreenHistory = false;
function showScreen(screenId: string): void {
  const current = document.body.dataset.activeScreen || document.querySelector(".screen.active")?.id || "dashboardScreen";
  if (current === screenId) return;
  if (!restoringScreenHistory) {
    window.history.pushState({ walletScreen: screenId }, "", "#" + screenId);
    screenHistory.push(screenId);
  }
  uiControllerFunctions.showScreen(screenId, localDateString);
}
function closeAddOverlay(): void {
  const dialog = $("addDialog");
  if (dialog instanceof HTMLDialogElement && dialog.open) {
    if (window.history.state?.walletScreen === "addScreen" && screenHistory.length > 1) window.history.back();
    else restorePreviousScreen();
  }
}
function finishAddOverlay(): void {
  const dialog = $("addDialog");
  if (dialog instanceof HTMLDialogElement && dialog.open) {
    const previousScreen = screenHistory.length > 1 ? (screenHistory[screenHistory.length - 2] ?? "dashboardScreen") : "dashboardScreen";
    const steps = window.history.state?.walletScreen === "addScreen" ? 1 : 0;
    screenHistory.splice(0, screenHistory.length, previousScreen);
    if (steps > 0) window.history.go(-steps);
    else {
      window.history.replaceState({ walletScreen: previousScreen }, "", location.pathname + location.search + "#" + previousScreen);
      uiControllerFunctions.showScreen(previousScreen, localDateString);
    }
  } else {
    showScreen(screenHistory[screenHistory.length - 1] ?? "dashboardScreen");
  }
}
function restorePreviousScreen(): void {
  const current = document.body.dataset.activeScreen || document.querySelector(".screen.active")?.id || "dashboardScreen";
  const hashScreen = window.location.hash.slice(1);
  const historyScreen = window.history.state?.walletScreen;
  const previous = document.getElementById(hashScreen)?.classList.contains("screen") ? hashScreen : (typeof historyScreen === "string" ? historyScreen : (screenHistory.length > 1 ? (screenHistory[screenHistory.length - 2] ?? "dashboardScreen") : "dashboardScreen"));
  screenHistory.splice(0, screenHistory.length, previous);
  if (current !== previous || $("addDialog")?.open) {
    restoringScreenHistory = true;
    uiControllerFunctions.showScreen(previous, localDateString);
    restoringScreenHistory = false;
  }
}
function toast(message: string, action: WalletUIController.ToastAction | null = null): void {
  uiControllerFunctions.toast(message, action);
}
function sortedActivePartitions(): WalletStorage.PartitionRecord[] {
  const composition = getAccountComposition();
  const byAccount = new Map(partitionRegistry.map(partition => [partition.account, partition]));
  const ranked = viewFunctions.sortPartitionEntries(partitionRegistry
    .filter(partition => !partition.isRetired)
    .map(partition => [partition.account, {
      displayName: partition.displayName || partition.account,
      total: composition[partition.account]?.total || 0,
      transactionCount: composition[partition.account]?.transactionCount || 0,
      lastActivityAt: composition[partition.account]?.lastActivityAt || ""
    }] as [string, { displayName: string; total: number; transactionCount: number; lastActivityAt: string }]));
  return ranked.map(([account]) => byAccount.get(account)!).filter(Boolean);
}
function defaultPartitionFor(containerId: string): string {
  const used = new Set([...$(containerId).querySelectorAll<HTMLSelectElement>(".account-input")]
    .map(select => canonicalPartitionKey(select.value)).filter(Boolean));
  const next = sortedActivePartitions().find(partition => !used.has(partition.account));
  return next?.displayName || next?.account || "";
}
function movementTemplate(account = ""): string {
  return viewFunctions.renderMovementTemplate(account, {
    denominations: DENOMINATIONS,
    escapeHTML,
    partitions: sortedActivePartitions()
  });
}
function syncMovementGoal(card: HTMLElement, partition: WalletStorage.PartitionRecord | undefined): void {
  const toggle = card.querySelector<HTMLInputElement>(".goal-enabled");
  const fields = card.querySelector<HTMLElement>(".partition-goal-fields");
  if (!toggle || !fields) return;
  const isNewPartition = card.querySelector<HTMLSelectElement>(".account-input")?.selectedOptions[0]?.dataset.newPartition === "true";
  const toggleLabel = toggle.closest<HTMLElement>(".partition-goal-toggle");
  if (toggleLabel) toggleLabel.hidden = !isNewPartition || $("reconciliationMode").checked;
  if (!isNewPartition) toggle.checked = false;
  toggle.disabled = !isNewPartition || $("reconciliationMode").checked;
  fields.hidden = !isNewPartition || !toggle.checked || $("reconciliationMode").checked;
  const target = card.querySelector<HTMLInputElement>(".goal-target-amount");
  const date = card.querySelector<HTMLInputElement>(".goal-target-date");
  const frequency = card.querySelector<HTMLSelectElement>(".goal-frequency");
  const weekday = card.querySelector<HTMLSelectElement>(".goal-weekday");
  const monthday = card.querySelector<HTMLInputElement>(".goal-monthday");
  const preferred = card.querySelector<HTMLInputElement>(".goal-preferred");
  const reminder = card.querySelector<HTMLInputElement>(".goal-reminder-time");
  if (date) date.min = localDateString();
  // Clear only when this is not a new partition, so confirming its name keeps what was typed.
  if (!isNewPartition) {
    if (target) target.value = "";
    if (date) date.value = "";
    if (frequency) frequency.value = "none";
    if (weekday) weekday.value = "1";
    if (monthday) monthday.value = "1";
    if (preferred) preferred.value = "0";
    if (reminder) reminder.value = "09:00";
  }
  card.querySelector<HTMLElement>(".goal-weekday-wrap")!.hidden = frequency?.value !== "weekly";
  card.querySelector<HTMLElement>(".goal-monthday-wrap")!.hidden = frequency?.value !== "monthly";
}
function syncMovementPartitionType(card: HTMLElement): void {
  const name = card.querySelector<HTMLSelectElement>(".account-input")!;
  const type = card.querySelector<HTMLInputElement>(".partition-type-input")!;
  if (!name || !type) return;
  const selectedValue = name.value;
  for (const item of sortedActivePartitions()) {
    const displayName = item.displayName || item.account;
    if (![...name.options].some(option => option.value === displayName)) {
      const option = document.createElement("option");
      option.value = displayName;
      option.textContent = displayName;
      name.appendChild(option);
    }
  }
  const key = canonicalPartitionKey(selectedValue);
  const partition = partitionRegistry.find(item =>
    canonicalPartitionKey(item.account) === key || canonicalPartitionKey(item.displayName) === key
  );
  card.setAttribute("aria-label", (name.value.trim() || "Unassigned partition") + " composition");
  if (partition) {
    type.value = partition.type;
    type.disabled = true;
    type.dataset.currentType = partition.type;
  } else {
    type.disabled = !key;
    type.value = type.dataset.newType || "physical";
  }
  syncMovementGoal(card, partition);
}
function readPartitionGoalUpdates(): Array<{ account: string; goal: WalletStorage.PartitionGoalConfig | null }> {
  const updates: Array<{ account: string; goal: WalletStorage.PartitionGoalConfig | null }> = [];
  for (const card of [...$("movementRows").querySelectorAll<HTMLElement>(".movement-card")]) {
    const account = canonicalPartitionKey(card.querySelector<HTMLSelectElement>(".account-input")?.value);
    const selected = card.querySelector<HTMLSelectElement>(".account-input")?.selectedOptions[0];
    if (selected?.dataset.newPartition !== "true") continue;
    const partition = partitionRegistry.find(item => item.account === account);
    const toggle = card.querySelector<HTMLInputElement>(".goal-enabled");
    if (!account || !toggle) continue;
    if (!toggle.checked) { if (partition?.goal) updates.push({ account, goal: null }); continue; }
    const targetValue = Number(card.querySelector<HTMLInputElement>(".goal-target-amount")?.value);
    const targetCents = Math.round(targetValue * 100);
    const targetDate = card.querySelector<HTMLInputElement>(".goal-target-date")?.value || "";
    const frequency = card.querySelector<HTMLSelectElement>(".goal-frequency")?.value || "none";
    const preferredValue = Number(card.querySelector<HTMLInputElement>(".goal-preferred")?.value || 0);
    const preferredCents = Math.round(preferredValue * 100);
    const reminderTime = card.querySelector<HTMLInputElement>(".goal-reminder-time")?.value || "09:00";
    if (!Number.isFinite(targetValue) || targetCents <= 0 || Math.abs(targetValue * 100 - targetCents) > .00001) throw new Error("Enter a valid savings goal target amount.");
    const createdDate = partition?.goal?.createdDate || localDateString();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || targetDate < createdDate) throw new Error("Choose a goal date on or after the partition goal start date.");
    if (!Number.isFinite(preferredValue) || preferredValue < 0 || Math.abs(preferredValue * 100 - preferredCents) > .00001) throw new Error("Enter a valid preferred contribution.");
    const schedule: WalletStorage.PartitionGoalConfig["schedule"] = { frequency: frequency as WalletStorage.PartitionGoalConfig["schedule"]["frequency"] };
    if (frequency === "weekly") schedule.weekday = Number(card.querySelector<HTMLSelectElement>(".goal-weekday")?.value || 1);
    if (frequency === "monthly") schedule.monthDay = Number(card.querySelector<HTMLInputElement>(".goal-monthday")?.value || 1);
    updates.push({ account, goal: { targetCents, targetDate, schedule, preferredCents, reminderTime, createdDate, paused: partition?.goal?.paused ?? false } });
  }
  return updates;
}
function addMovementRow(account: string, containerId = "movementRows"): AppElement {
  const selectedAccount = account || defaultPartitionFor(containerId);
  const card = movementFormFunctions.addMovementRow($(containerId), selectedAccount, {
    denominations: DENOMINATIONS, numeric, entryAmount, formatMoney,
    createTemplateContainer: () => document.createElement("div"),
    renderTemplate: movementTemplate,
    updateTotals: () => updateEntryTotal(containerId)
  });
  syncMovementPartitionType(card);
  const name = card.querySelector<HTMLSelectElement>(".account-input")!;
  const type = card.querySelector<HTMLInputElement>(".partition-type-input")!;
  const newButton = card.querySelector<HTMLButtonElement>(".new-partition-button")!;
  const newFields = card.querySelector<HTMLElement>(".new-partition-fields")!;
  const newName = card.querySelector<HTMLInputElement>(".new-partition-input")!;
  const newError = card.querySelector<HTMLElement>(".new-partition-error")!;
  const confirmNew = card.querySelector<HTMLButtonElement>(".confirm-new-partition")!;
  const cancelNew = card.querySelector<HTMLButtonElement>(".cancel-new-partition")!;
  name.addEventListener("change", () => {
    syncMovementPartitionType(card);
    updateEntryTotal(containerId);
  });
  const goalToggle = card.querySelector<HTMLInputElement>(".goal-enabled")!;
  const goalFields = card.querySelector<HTMLElement>(".partition-goal-fields")!;
  goalToggle.addEventListener("change", () => {
    goalFields.hidden = !goalToggle.checked || $("reconciliationMode").checked;
    if (goalToggle.checked) {
      const date = card.querySelector<HTMLInputElement>(".goal-target-date")!;
      if (!date.value) date.value = $("dateInput").value || localDateString();
    }
  });
  card.querySelector<HTMLSelectElement>(".goal-frequency")!.addEventListener("change", event => {
    const value = (event.currentTarget as HTMLSelectElement).value;
    card.querySelector<HTMLElement>(".goal-weekday-wrap")!.hidden = value !== "weekly";
    card.querySelector<HTMLElement>(".goal-monthday-wrap")!.hidden = value !== "monthly";
  });
  newButton.addEventListener("click", () => {
    newFields.hidden = false;
    const goalToggleLabel = card.querySelector<HTMLElement>(".partition-goal-toggle")!;
    goalToggleLabel.hidden = $("reconciliationMode").checked;
    goalToggle.checked = false;
    goalToggle.disabled = $("reconciliationMode").checked;
    goalFields.hidden = true;
    newName.focus();
  });
  cancelNew.addEventListener("click", () => {
    newFields.hidden = true;
    goalToggle.checked = false;
    goalToggle.closest<HTMLElement>(".partition-goal-toggle")!.hidden = true;
    goalFields.hidden = true;
    newName.value = "";
    newError.textContent = "";
  });
  confirmNew.addEventListener("click", () => {
    const displayName = newName.value.trim();
    if (!displayName) {
      newError.textContent = "Enter a partition name.";
      newName.focus();
      return;
    }
    const key = canonicalPartitionKey(displayName);
    const existing = partitionRegistry.find(item => item.account === key);
    if (existing) {
      const existingName = existing.displayName || existing.account;
      if (![...name.options].some(option => option.value === existingName)) {
        const option = document.createElement("option");
        option.value = existingName;
        option.textContent = existingName;
        name.appendChild(option);
      }
      name.value = existingName;
    } else {
      const duplicate = [...$(containerId).querySelectorAll<HTMLSelectElement>(".account-input")].some(input =>
        input !== name && canonicalPartitionKey(input.value) === key
      );
      if (duplicate) {
        newError.textContent = "This partition is already used in this transaction.";
        newName.focus();
        return;
      }
      const option = document.createElement("option");
      option.value = displayName;
      option.textContent = displayName;
      option.dataset.newPartition = "true";
      name.appendChild(option);
      name.value = displayName;
    }
    newFields.hidden = true;
    newName.value = "";
    newError.textContent = "";
    syncMovementPartitionType(card);
    updateEntryTotal(containerId);
  });
  return card;
}
function inferMovementMode(entry: AppMovement): "cash" | "digital" | "mixed" {
  return domainFunctions.inferMovementMode(entry);
}
function readMovement(card: HTMLElement): AppMovement {
  const movement = movementFormFunctions.readMovement(card, {
    denominations: DENOMINATIONS, numeric, entryAmount
  });
  const partition = partitionRegistry.find(item => item.account === canonicalPartitionKey(movement.account));
  return {
    ...movement,
    displayName: partition?.displayName || movement.account,
    partitionType: partition?.type || "physical"
  };
}
function hasMovementAmount(entry: AppMovement): boolean {
  return entry.counts.some(count => numeric(count) !== 0) || numeric(entry.digital) !== 0;
}
function buildReconciliationCorrection(
  counted: AppMovement,
  card: HTMLElement,
  displayNameOverride = ""
): { expected: WalletApp.AccountComposition; correction: WalletReconciliationController.CorrectionMovementResult; displayName: string } {
  const key = canonicalPartitionKey(counted.account);
  const expected = getAccountComposition()[key];
  if (!expected || expected.isRetired) throw new Error("Choose an active partition to reconcile.");
  const partition = partitionRegistry.find(item =>
    canonicalPartitionKey(item.account) === key || canonicalPartitionKey(item.displayName) === key
  );
  const displayName = displayNameOverride || partition?.displayName ||
    card.querySelector<HTMLSelectElement>(".account-input")?.selectedOptions[0]?.textContent?.trim() ||
    expected.displayName;
  const countedDigitalRaw = card.querySelector<HTMLInputElement>(".digital-input")?.value ?? "0";
  const countedDigitalCents = reconciliationControllerFunctions.parseDigitalCents(countedDigitalRaw || "0");
  const expectedDigitalCents = reconciliationControllerFunctions.parseDigitalCents(String(expected.digital || 0));
  const correction = reconciliationControllerFunctions.buildCorrectionMovement({
    account: key,
    displayName,
    expectedCounts: expected.type === "digital" ? Array(9).fill(0) : expected.counts,
    countedCounts: expected.type === "digital" ? Array(9).fill(0) : counted.counts,
    expectedDigitalCents: expected.type === "physical" ? 0 : expectedDigitalCents,
    countedDigitalCents: expected.type === "physical" ? 0 : countedDigitalCents,
    denominations: DENOMINATIONS
  });
  return { expected, correction, displayName };
}
function updateReconciliationPreview(): void {
  let netAdjustment = 0;
  let invalid = false;
  $("movementRows").querySelectorAll<HTMLElement>(".movement-card").forEach(card => {
    const amount = card.querySelector<HTMLElement>(".movement-amount")!;
    const value = card.querySelector<HTMLElement>(".movement-value")!;
    const label = amount.firstChild;
    try {
      const counted = readMovement(card);
      if (!counted.account.trim()) throw new Error("Select a partition to compare.");
      const { correction } = buildReconciliationCorrection(counted, card);
      const expectedTotal = correction.beforeTotalCents / 100;
      const countedTotal = correction.afterTotalCents / 100;
      const difference = correction.deltaTotalCents / 100;
      if (label) label.textContent = "Expected " + formatMoney(expectedTotal) + " · Counted " + formatMoney(countedTotal) + " · Difference: ";
      value.textContent = signedMoney(difference);
      value.setAttribute("aria-label", "Difference " + signedMoney(difference) + "; expected " + formatMoney(expectedTotal) + "; counted " + formatMoney(countedTotal));
      netAdjustment += difference;
    } catch {
      invalid = true;
      if (label) label.textContent = "Expected · Counted · Difference: ";
      value.textContent = "Check amounts";
      value.removeAttribute("aria-label");
    }
  });
  $("entryNet").textContent = invalid ? "Check amounts" : signedMoney(netAdjustment);
}
function updateEntryTotal(containerId = "movementRows"): void {
  movementFormFunctions.updateMovementTotals(
    $(containerId),
    $(containerId === "editMovementRows" ? "editEntryNet" : "entryNet"),
    { denominations: DENOMINATIONS, numeric, entryAmount, formatMoney }
  );
  if (containerId === "movementRows") {
    const reconciliation = $("reconciliationMode").checked;
    $("transactionForm").querySelector(".entry-total span")!.textContent = reconciliation ? "Net adjustment" : "Transaction net";
    if (reconciliation) {
      updateReconciliationPreview();
    } else {
      $("movementRows").querySelectorAll<HTMLElement>(".movement-amount").forEach(amount => {
        if (amount.firstChild) amount.firstChild.textContent = "Movement total: ";
        amount.querySelector<HTMLElement>(".movement-value")?.removeAttribute("aria-label");
      });
    }
  }
}
function validateTransactionRecord(item: unknown): AppTransaction {
  return domainFunctions.validateTransactionRecord(item, DENOMINATIONS);
}
function mergeEditedTransaction(current: AppTransaction, description: string, date: string, entries: AppMovement[]): AppTransaction {
  return domainFunctions.mergeEditedTransaction(current, description, date, entries, DENOMINATIONS);
}
function createTransactionRecord(id: string, date: string, description: string, entries: AppMovement[], createdAt: string): AppTransaction {
  return domainFunctions.createTransactionRecord(id, date, description, entries, createdAt, DENOMINATIONS);
}
async function openTransactionEditor(id: string): Promise<void> {
  const item = await transactionController.getTransaction(id);
  if (!item) return;
  editingTransactionId = id;
  $("editDescription").value = item.description;
  $("editDate").value = item.date;
  $("editMovementRows").innerHTML = "";
  item.entries.forEach(entry => {
    const card = addMovementRow(entry.displayName || entry.account, "editMovementRows");
    card.querySelector<HTMLInputElement>(".digital-input")!.value = String(entry.digital);
    DENOMINATIONS.forEach((value, index) => {
      card.querySelector<HTMLInputElement>('[data-denom="' + value + '"]')!.value = String(entry.counts[index]);
    });
  });
  updateEntryTotal("editMovementRows");
  $("editError").textContent = "";
  $("editDialog").showModal();
}
async function saveTransactionEdit(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  try {
    const entries = [...$("editMovementRows").querySelectorAll<HTMLElement>(".movement-card")].map(readMovement).filter(hasMovementAmount);
    if (entries.some(entry => !entry.account.trim())) throw new Error("Select an existing partition or create a new one for each movement.");
    await ensurePartitionRegistry(entries);
    if (!editingTransactionId) return;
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
    $("editError").textContent = (error instanceof Error ? error.message : String(error));
  }
}
async function deleteTransaction(id: string): Promise<void> {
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
function buildDigitalTransfer(source: unknown, destination: unknown, amount: unknown): AppMovement[] | null {
  return domainFunctions.buildDigitalTransfer(source, destination, amount, DENOMINATIONS);
}
async function submitTransaction(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  try {
    const isReconciliation = $("reconciliationMode").checked;
    const rows = [...$("movementRows").querySelectorAll<HTMLElement>(".movement-card")].map(readMovement);
    const countedOrOrdinary = isReconciliation ? rows : rows.filter(entry => hasMovementAmount(entry) ||
      (Boolean(entry.account.trim()) && !partitionRegistry.some(item => item.account === canonicalPartitionKey(entry.account))));
    if (countedOrOrdinary.some(entry => !entry.account.trim())) {
      throw new Error("Select an existing partition or create a new one for each movement.");
    }
    let movements = countedOrOrdinary;
    if (isReconciliation) {
      if (!countedOrOrdinary.length) throw new Error("Add at least one partition to count.");
      const availablePartitions = await storageFunctions.getPartitions();
      const seen = new Set<string>();
      movements = countedOrOrdinary.map((counted, index) => {
        const key = canonicalPartitionKey(counted.account);
        if (seen.has(key)) throw new Error("A partition can only be reconciled once in a transaction.");
        seen.add(key);
        const card = $("movementRows").querySelectorAll<HTMLElement>(".movement-card")[index];
        if (!card) throw new Error("A selected partition row is missing.");
        const partition = availablePartitions.find(item => canonicalPartitionKey(item.account) === key);
        const displayNameOverride = partition?.displayName ||
          card.querySelector<HTMLSelectElement>(".account-input")?.selectedOptions[0]?.textContent?.trim() ||
          "";
        const { expected, correction, displayName } = buildReconciliationCorrection(counted, card, displayNameOverride);
        if (!correction.movement) return null as unknown as AppMovement;
        return {
          ...correction.movement,
          displayName,
          partitionType: expected.type
        } as AppMovement;
      }).filter((movement): movement is AppMovement => movement !== null);
      if (!movements.length) throw new Error("All selected partitions already match. No transaction was created.");
      if (!$("descriptionInput").value.trim()) $("descriptionInput").value = "Balance reconciliation";
    }
    const goalUpdates = isReconciliation ? [] : readPartitionGoalUpdates();
    const registryEntries = countedOrOrdinary;
    // Decided before registration: a new partition may start empty.
    const createsPartition = !isReconciliation && registryEntries.some(entry => !partitionRegistry.some(item => item.account === canonicalPartitionKey(entry.account)));
    await ensurePartitionRegistry(registryEntries);
    await transactionController.createTransaction({
      date: $("dateInput").value,
      description: $("descriptionInput").value,
      movements,
      createsPartition, goalUpdates
    });
    $("transactionForm").reset();
    $("movementRows").innerHTML = "";
    $("reconciliationMode").checked = false;
    syncReconciliationMode();
    addMovementRow("");
    $("dateInput").value = localDateString();
    $("formError").textContent = "";
    finishAddOverlay();
    toast(isReconciliation ? "Balances reconciled" : "Transaction saved on this device");
  } catch (error) {
    $("formError").textContent = "Could not save this transaction: " + (error instanceof Error ? error.message : String(error));
  }
}
function syncReconciliationMode(): void {
  const enabled = $("reconciliationMode").checked;
  $("transactionForm").classList.toggle("reconciliation-mode", enabled);
  $("transactionModeDescription").textContent = enabled
    ? "Enter the counted balances in the same partition rows. Saving records only the differences."
    : "Record movements between your partitions.";
  $("descriptionInput").setAttribute("placeholder", enabled ? "Balance reconciliation" : "e.g. Jeep fare, allowance, groceries");
  // Reconciliation supplies its own default description in submitTransaction; native required validation must not block that handler.
  if (enabled) $("descriptionInput").removeAttribute("required");
  else $("descriptionInput").setAttribute("required", "");

  $("transactionSubmit").textContent = enabled ? "Save reconciliation" : "Save transaction";
  $("transactionForm").querySelector(".form-section-title h2")!.textContent = enabled
    ? "Partitions being counted"
    : "Partitions in this transaction";
  $("addMovementButton").textContent = enabled ? "Add partition to count" : "Add partition";
  $("movementRows").querySelectorAll<HTMLElement>(".movement-card").forEach(card => {
    const toggle = card.querySelector<HTMLInputElement>(".goal-enabled");
    const fields = card.querySelector<HTMLElement>(".partition-goal-fields");
    if (toggle) toggle.disabled = enabled || !card.querySelector<HTMLSelectElement>(".account-input")?.value;
    if (fields && enabled) fields.hidden = true;
    else if (fields && toggle) fields.hidden = !toggle.checked;
  });
  updateEntryTotal();
}


async function init(): Promise<void> {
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
    document.addEventListener("wallet:partitions-changed", () => { void refreshState(); });
    addMovementRow("");
    $("dateInput").value = localDateString();
    ["dateInput", "dateFromFilter", "dateToFilter"].forEach(id => { $(id).addEventListener("change", () => syncDateDisplay(id)); syncDateDisplay(id); });
    if (!window.history.state?.walletScreen) {
      window.history.replaceState({ walletScreen: "dashboardScreen" }, "", location.pathname + location.search + "#dashboardScreen");
    }
    window.addEventListener("popstate", restorePreviousScreen);
    document.addEventListener("click", event => { const target = event.target; const button = target instanceof Element ? target.closest<HTMLButtonElement>("[data-screen]") : null; if (button) { const screen = button.dataset.screen; if (screen) showScreen(screen); } });
    uiControllerFunctions.installEdgeNavigation(showScreen);
    $("closeAddButton").addEventListener("click", closeAddOverlay);
    $("addDialog").addEventListener("cancel", event => { event.preventDefault(); closeAddOverlay(); });
    $("addDialog").addEventListener("click", event => { if (event.target === $("addDialog")) closeAddOverlay(); });
    $("searchInput").addEventListener("input", () => { ledgerLimit = 50; renderLedger(); });
    ["dateFromFilter", "dateToFilter"].forEach(id => $(id).addEventListener("change", () => {
      syncHistoryNavigationFromCustomRange();
      ledgerLimit = 50;
      renderLedger();
    }));
    document.querySelectorAll<HTMLButtonElement>("[data-history-period]").forEach(button => button.addEventListener("click", () => {
      const period = button.dataset.historyPeriod;
      if (period === "today") applyHistoryPeriod("day");
      else if (period === "week" || period === "month") applyHistoryPeriod(period);
    }));
    $("historyMonth").addEventListener("change", () => applyHistoryMonth($("historyMonth").value));
    $("previousHistoryMonth").addEventListener("click", () => shiftHistoryMonth(-1));
    $("nextHistoryMonth").addEventListener("click", () => shiftHistoryMonth(1));
    $("clearDateFilters").addEventListener("click", () => {
      setHistoryRange("", "", "", null);
    });
    $("loadMoreTransactions").addEventListener("click", () => { ledgerLimit += 50; renderLedger(); });
    $("managePartitionsButton").addEventListener("click", openPartitionManager);
    $("closePartitionManager").addEventListener("click", () => $("partitionManagerDialog").close());
    $("createPartitionButton").addEventListener("click", createManagedPartition);
    $("addMovementButton").addEventListener("click", () => addMovementRow("", "movementRows"));
    $("addEditMovementButton").addEventListener("click", () => addMovementRow("", "editMovementRows"));
    $("goalReminder").addEventListener("click", event => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-goal-reminder-open]") : null;
      if (button?.dataset.goalReminderOpen) openGoalReminder(button.dataset.goalReminderOpen);
    });
    $("partitionGoalDetail").addEventListener("click", event => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-toggle-goal-pause]") : null;
      if (button?.dataset.toggleGoalPause) void togglePartitionGoalPaused(button.dataset.toggleGoalPause);
    });
    window.setInterval(renderGoalReminder, 60000);
    $("partitionManagerList").addEventListener("change", event => {
      const select = event.target instanceof HTMLSelectElement ? event.target : null;
      if (select) updateManagedPartitionType(select);
    });
    $("partitionManagerList").addEventListener("click", event => {
      const target = event.target instanceof Element ? event.target : null;
      const retireButton = target?.closest<HTMLButtonElement>("[data-retire-partition]") || null;
      if (retireButton) { void retireManagedPartition(retireButton); return; }
      const reactivateButton = target?.closest<HTMLButtonElement>("[data-reactivate-partition]") || null;
      if (reactivateButton) { void reactivateManagedPartition(reactivateButton); return; }
      const visibilityButton = target?.closest<HTMLButtonElement>("[data-toggle-partition-hidden]") || null;
      if (visibilityButton) toggleManagedPartitionVisibility(visibilityButton);
    });
    ["accountGrid", "allAccounts"].forEach(id => $(id).addEventListener("click", event => {
      if (event.target instanceof Element && event.target.closest("[data-manage-partitions]")) openPartitionManager();
    }));
    $("backToPartitions").addEventListener("click", () => showScreen("accountsScreen"));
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
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-open-partition]") : null;
      if (button?.dataset.openPartition) openPartitionDetail(button.dataset.openPartition);
    }));
    $("reconciliationMode").addEventListener("change", syncReconciliationMode);
    $("transactionForm").addEventListener("submit", submitTransaction);
    $("ledgerTransactions").addEventListener("click", async event => {
      const target = event.target instanceof Element ? event.target : null;
      const edit = target?.closest<HTMLButtonElement>("[data-edit]") || null;
      const remove = target?.closest<HTMLButtonElement>("[data-delete]") || null;
      if (edit?.dataset.edit) await openTransactionEditor(edit.dataset.edit);
      const deleteId = remove?.dataset.delete;
      if (deleteId) {
        try { await deleteTransaction(deleteId); }
        catch (error) { alert("Delete failed: " + (error instanceof Error ? error.message : String(error))); }
      }
    });
    $("editForm").addEventListener("submit", saveTransactionEdit);
    $("cancelEdit").addEventListener("click", () => $("editDialog").close());
  } catch (error) {
    $("accountGrid").innerHTML = '<div class="empty-state">Unable to load your tracker: ' + escapeHTML((error instanceof Error ? error.message : String(error))) + '</div>';
    $("totalBalance").textContent = "Unavailable";
    console.error(error);
  }
}
function configureServiceWorkerUpdates(): void {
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
if (typeof module !== "undefined" && module.exports) module.exports = { sortTransactions, moneyNumber, numeric, canonicalPartitionKey, validatePartitionName, validateTransactionRecord, mergeEditedTransaction, createTransactionRecord, entryAmount, transactionNet, localDateString, formatMoney, signedMoney, escapeHTML, getAccountComposition, getTotalComposition, getRecentDescriptions, transactionDateKey, matchesDateRange, buildDigitalTransfer, calculateCashReconciliation, inferMovementMode };
if (typeof document !== "undefined") {
  configureServiceWorkerUpdates();
  init();
}