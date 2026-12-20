namespace WalletView {
  interface ViewMovement {
    account: string;
    displayName?: string;
    counts: readonly number[];
    digital: number;
  }

  interface ViewTransaction {
    id: string;
    date: string;
    description: string;
    entries: ViewMovement[];
  }

  interface ViewAccount {
    displayName: string;
    total: number;
    cash: number;
    digital: number;
    counts: readonly number[];
    transactionCount?: number;
    lastActivityAt?: string;
    isHidden?: boolean;
    isRetired?: boolean;
  }

  interface ViewHelpers {
    denominations: readonly number[];
    escapeHTML(value: unknown): string;
    formatMoney(value: number): string;
    signedMoney(value: number): string;
    entryAmount(entry: ViewMovement): number;
    numeric(value: unknown): number;
    transactionNet(item: ViewTransaction): number;
    inferMovementMode(entry: ViewMovement): string;
    formatDateHeading?(key: string): string;
    transactionDateKey?(value: string): string;
  }

  export interface CashReconciliationViewData {
    expectedTotal: number;
    countedTotal: number;
    variance: number;
    denominationDetails: Array<{
      denomination: number;
      expected: number;
      counted: number;
      difference: number;
    }>;
  }

  export function renderReconciliationResult(
    comparison: CashReconciliationViewData,
    helpers: Pick<ViewHelpers, "formatMoney">
  ): string {
    const mismatches = comparison.denominationDetails.filter(item => item.difference !== 0);
    const mismatchHTML = mismatches.length
      ? '<div class="reconcile-mismatches">' + mismatches.map(item => '<div><span>₱' + item.denomination + '</span><span>Ledger ' + item.expected + ' · Counted ' + item.counted + ' · ' + (item.difference > 0 ? "+" : "") + item.difference + '</span></div>').join("") + '</div>'
      : '<p class="reconcile-match-note">All denomination counts match.</p>';
    return '<div class="reconcile-totals"><span>Ledger cash<b>' + helpers.formatMoney(comparison.expectedTotal) + '</b></span><span>Counted cash<b>' + helpers.formatMoney(comparison.countedTotal) + '</b></span></div><strong class="reconcile-variance ' + (comparison.variance === 0 ? "balanced" : "unbalanced") + '">' + (comparison.variance > 0 ? "Over by " : comparison.variance < 0 ? "Short by " : "Balanced · ") + helpers.formatMoney(Math.abs(comparison.variance)) + '</strong>' + mismatchHTML;
  }

  export function renderDigitalReconciliationResult(
    expectedCents: number,
    countedCents: number,
    helpers: Pick<ViewHelpers, "formatMoney">
  ): string {
    const varianceCents = countedCents - expectedCents;
    const label = varianceCents > 0 ? "Over by " : varianceCents < 0 ? "Short by " : "Balanced · ";
    return '<div class="reconcile-digital-summary"><span>Ledger digital<b>' + helpers.formatMoney(expectedCents / 100) + '</b></span><span>Counted digital<b>' + helpers.formatMoney(countedCents / 100) + '</b></span><strong class="reconcile-variance ' + (varianceCents === 0 ? "balanced" : "unbalanced") + '">' + label + helpers.formatMoney(Math.abs(varianceCents) / 100) + '</strong></div>';
  }

  export function renderAccountDetail(
    name: string,
    account: ViewAccount,
    helpers: Pick<ViewHelpers, "escapeHTML" | "formatMoney">
  ): string {
    return '<button type="button" class="account-detail" data-open-partition="' + helpers.escapeHTML(account.displayName || name) + '"><span class="account-detail-copy"><strong>' + helpers.escapeHTML(account.displayName || name) + '</strong><small>Balance details and activity</small></span><span class="account-detail-total">' + helpers.formatMoney(account.total) + '</span></button>';
  }

  export function renderAccountCard(
    name: string,
    account: ViewAccount,
    helpers: Pick<ViewHelpers, "escapeHTML" | "formatMoney">
  ): string {
    return '<button type="button" class="account-card" data-open-partition="' + helpers.escapeHTML(account.displayName || name) + '"><span class="account-name">' + helpers.escapeHTML(account.displayName || name) + '</span><span class="account-balance">' + helpers.formatMoney(account.total) + '</span><span class="account-meta">View partition</span></button>';
  }

  export function renderPartitionActivity(
    item: ViewTransaction,
    accountKey: string,
    helpers: ViewHelpers
  ): string {
    const entries = item.entries.filter(entry => entry.account === accountKey);
    const amount = entries.reduce((sum, entry) => sum + helpers.entryAmount(entry), 0);
    const counts = helpers.denominations.map((denomination, index) => entries.reduce((sum, entry) => sum + helpers.numeric(entry.counts?.[index]), 0));
    const cashParts = counts.map((count, index) => count ? count + ' × ₱' + helpers.denominations[index] : '').filter(Boolean);
    const digital = entries.reduce((sum, entry) => sum + helpers.numeric(entry.digital), 0);
    if (digital) cashParts.push('Digital ' + helpers.signedMoney(digital));
    const hasCash = entries.some(entry => Array.isArray(entry.counts) && entry.counts.some(count => helpers.numeric(count) !== 0));
    const hasDigital = entries.some(entry => helpers.numeric(entry.digital) !== 0);
    const mode = hasCash && hasDigital ? 'mixed' : hasCash ? 'cash' : 'digital';
    const modeLabel = mode === 'cash' ? 'Physical cash' : mode === 'mixed' ? 'Cash + digital' : 'Digital';
    return '<article class="transaction-item partition-activity-item" data-movement-mode="' + mode + '"><div class="transaction-main"><div class="transaction-description">' + helpers.escapeHTML(item.description) + '</div><div class="transaction-meta">' + helpers.escapeHTML(item.date) + ' · <span class="movement-type-label">' + modeLabel + '</span>' + (cashParts.length ? ' · ' + helpers.escapeHTML(cashParts.join(' · ')) : '') + '</div></div><div class="transaction-amount ' + (amount > 0 ? 'positive' : amount < 0 ? 'negative' : '') + '">' + helpers.signedMoney(amount) + '</div></article>';
  }


  export function renderMovementTemplate(
    account: string,
    helpers: Pick<ViewHelpers, "denominations" | "escapeHTML"> & {
      partitions: readonly { account: string; displayName?: string }[];
    }
  ): string {
    const denominationFields = [...helpers.denominations].reverse().map(value => '<label class="denom-field"><span>₱' + value + '</span><span class="denom-stepper"><button type="button" data-denom-step="-1" aria-label="Decrease ₱' + value + ' cash count">−</button><input type="number" step="1" inputmode="numeric" data-denom="' + value + '" value="0" aria-label="₱' + value + ' cash count"><button type="button" data-denom-step="1" aria-label="Increase ₱' + value + ' cash count">+</button></span></label>').join("");
    const options = helpers.partitions.map(partition => {
      const value = partition.displayName || partition.account;
      return '<option value="' + helpers.escapeHTML(value) + '"' + (value === account ? " selected" : "") + '>' + helpers.escapeHTML(value) + '</option>';
    }).join("");
    const legacyOption = account && !helpers.partitions.some(partition => (partition.displayName || partition.account) === account)
      ? '<option value="' + helpers.escapeHTML(account) + '" selected>' + helpers.escapeHTML(account) + '</option>'
      : "";
    return '<section class="movement-card" role="group" aria-label="Partition composition"><div class="movement-top"><div class="partition-picker"><label class="field-label account-field">Partition<select class="account-input" aria-label="Select existing partition"><option value="">Select partition</option>' + options + legacyOption + '</select></label><button class="text-button new-partition-button" type="button">New partition</button><div class="new-partition-fields" hidden><label class="field-label">New partition name<input class="new-partition-input" type="text" autocomplete="off" placeholder="Partition name"></label><div class="new-partition-actions"><button class="secondary-button confirm-new-partition" type="button">Use partition</button><button class="text-button cancel-new-partition" type="button">Cancel</button></div><p class="form-error new-partition-error" role="alert"></p></div></div><label class="field-label partition-type-field">Type<select class="partition-type-input" aria-label="Partition type" disabled><option value="physical" selected>Physical</option><option value="digital">Digital</option><option value="mixed">Mixed</option></select></label><button class="remove-movement" type="button" aria-label="Remove partition movement">×</button></div><div class="movement-composition"><div class="composition-section-title">Physical cash</div><div class="denom-grid">' + denominationFields + '</div><label class="field-label digital-field">Digital amount (₱)<input class="digital-input" type="number" step="0.01" inputmode="decimal" value="0"></label></div><div class="movement-amount">Movement total: <span class="movement-value">₱0.00</span></div></section>';
  }

  export function renderTransaction(
    item: ViewTransaction,
    actions: boolean,
    helpers: ViewHelpers
  ): string {
    const net = helpers.transactionNet(item);
    const detail = item.entries.map(entry => (entry.displayName || entry.account) + " " + helpers.signedMoney(helpers.entryAmount(entry))).join(" · ") || "No partition";
    const symbol = net > 0 ? "↗" : net < 0 ? "↘" : "⇄";
    const dateKey = helpers.transactionDateKey ? helpers.transactionDateKey(item.date) : item.date;
    const dateLabel = helpers.formatDateHeading ? helpers.formatDateHeading(dateKey) : helpers.escapeHTML(item.date);
    const movementDetails = item.entries.map(entry => {
      const cash = entry.counts.map((count, index) => count ? count + " × ₱" + helpers.denominations[index] : "").filter(Boolean);
      const parts = cash.concat(entry.digital ? ["Digital " + helpers.signedMoney(entry.digital)] : []);
      const mode = helpers.inferMovementMode(entry);
      const modeLabel = mode === "cash" ? "Physical cash" : mode === "mixed" ? "Cash + digital" : "Digital";
      return '<div class="transaction-breakdown-row" data-movement-mode="' + mode + '"><div><strong>' + helpers.escapeHTML(entry.displayName || entry.account) + '</strong><small><span class="movement-type-label">' + modeLabel + '</span>' + (parts.length ? ' · ' + helpers.escapeHTML(parts.join(" · ")) : '') + '</small></div><span>' + helpers.signedMoney(helpers.entryAmount(entry)) + '</span></div>';
    }).join("");
    return '<article class="transaction-item"><div class="transaction-icon">' + symbol + '</div><div class="transaction-main"><div class="transaction-description">' + helpers.escapeHTML(item.description) + '</div><div class="transaction-meta">' + dateLabel + ' · ' + helpers.escapeHTML(detail) + '</div></div><div class="transaction-amount ' + (net > 0 ? "positive" : net < 0 ? "negative" : "") + '">' + helpers.signedMoney(net) + '</div><details class="transaction-breakdown"><summary>Movement details</summary>' + movementDetails + '</details>' + (actions ? '<div class="transaction-actions"><button type="button" data-edit="' + helpers.escapeHTML(item.id) + '" aria-label="Edit transaction">Edit</button><button type="button" data-delete="' + helpers.escapeHTML(item.id) + '" aria-label="Delete transaction">Delete</button></div>' : '') + '</article>';
  }

  export function renderAccountFilters(
    accounts: readonly { account: string; displayName: string }[],
    selectedAccount: string,
    escapeHTML: (value: unknown) => string
  ): string {
    return '<button class="filter-chip ' + (selectedAccount === "all" ? "selected" : "") + '" data-account="all">All partitions</button>' + accounts.map(item =>
      '<button class="filter-chip ' + (selectedAccount === item.account ? "selected" : "") + '" data-account="' + escapeHTML(item.account) + '">' + escapeHTML(item.displayName) + '</button>'
    ).join("");
  }

  export function renderDescriptionSuggestions(
    descriptions: readonly string[],
    escapeHTML: (value: unknown) => string
  ): string {
    return descriptions.map(description => '<option value="' + escapeHTML(description) + '"></option>').join("");
  }

  export interface DashboardAggregate {
    total: number;
    cash: number;
    digital: number;
  }

  export interface DashboardViewModel {
    selectedAccount: string;
    accountNames: string[];
    accountFilters: { account: string; displayName: string }[];
    totalBalance: string;
    totalCashBalance: string;
    totalDigitalBalance: string;
    accountCount: string;
    transactionCount: string;
    accountGridHTML: string;
    accountNameListHTML: string;
    allAccountsHTML: string;
    recentTransactionsHTML: string;
  }

  export function sortPartitionEntries<T extends {
    displayName: string;
    total: number;
    transactionCount?: number;
    lastActivityAt?: string;
  }>(entries: readonly [string, T][]): [string, T][] {
    return [...entries].sort(([leftKey, a], [rightKey, b]) => {
      const frequency = Number(b.transactionCount || 0) - Number(a.transactionCount || 0);
      if (frequency) return frequency;
      const updated = String(b.lastActivityAt || "").localeCompare(String(a.lastActivityAt || ""));
      if (updated) return updated;
      const amount = Number(b.total || 0) - Number(a.total || 0);
      if (amount) return amount;
      return a.displayName.localeCompare(b.displayName) || leftKey.localeCompare(rightKey);
    });
  }

  export function buildDashboardViewModel(
    accounts: Readonly<Record<string, PartitionDetailAccount>>,
    aggregate: DashboardAggregate,
    transactions: readonly ViewTransaction[],
    selectedAccount: string,
    helpers: Pick<ViewHelpers, "escapeHTML" | "formatMoney"> & {
      renderAccountCard(name: string, account: ViewAccount): string;
      renderAccountDetail(name: string, account: ViewAccount): string;
      renderTransaction(item: ViewTransaction, actions: boolean): string;
    },
    totalTransactionCount = transactions.length
  ): DashboardViewModel {
    const accountEntries = sortPartitionEntries(Object.entries(accounts));
    const retiredEntries = accountEntries.filter(([, account]) => account.isRetired === true);
    const currentEntries = accountEntries.filter(([, account]) => account.isRetired !== true);
    const hiddenEntries = currentEntries.filter(([, account]) => account.isHidden === true);
    const visibleEntries = currentEntries.filter(([, account]) => account.isHidden !== true);
    const inactiveEntries = visibleEntries.filter(([, account]) =>
      Number(account.transactionCount) > 0 &&
      account.counts.every(count => Number(count) === 0) &&
      Number(account.digital) === 0
    );
    const inactiveKeys = new Set(inactiveEntries.map(([account]) => account));
    const activeEntries = visibleEntries.filter(([account]) => !inactiveKeys.has(account));
    const accountKeys = accountEntries.map(([account]) => account);
    const accountNames = accountEntries.map(([, account]) => account.displayName);
    const accountFilters = accountEntries.map(([account, detail]) => ({ account, displayName: detail.displayName }));
    const normalizedAccount = selectedAccount !== "all" && !accountKeys.includes(selectedAccount)
      ? "all"
      : selectedAccount;
    const recent = [...transactions].reverse().slice(0, 6);
    const noPartitionsHTML = '<div class="empty-state"><p>No partitions yet. Add your first transaction to start tracking.</p><button type="button" class="primary-button empty-state-action" data-screen="addScreen">Add first transaction</button></div>';
    const noActiveHTML = '<div class="empty-state"><p>No active partitions. Previous activity is available in Inactive / Retired history. Add a movement to reactivate a partition.</p><button type="button" class="primary-button empty-state-action" data-screen="addScreen">Add movement</button></div>';
    const noVisibleHTML = '<div class="empty-state"><p>All partitions are hidden. They still count toward your wallet balance and remain in history.</p><button type="button" class="primary-button empty-state-action" data-manage-partitions>Manage hidden partitions</button></div>';
    const inactiveHTML = inactiveEntries.length
      ? '<details class="inactive-partitions" aria-label="Inactive partition history"><summary><span>Inactive / history</span><span class="inactive-count">' + inactiveEntries.length + '</span></summary><div class="inactive-partition-list">' + inactiveEntries.map(([name, account]) => helpers.renderAccountDetail(name, account)).join("") + '</div></details>'
      : "";
    const hiddenHTML = hiddenEntries.length
      ? '<details class="hidden-partitions" aria-label="Hidden partitions"><summary><span>Hidden partitions</span><span class="inactive-count">' + hiddenEntries.length + '</span></summary><div class="hidden-partition-list">' + hiddenEntries.map(([name, account]) => helpers.renderAccountDetail(name, account)).join("") + '</div></details>'
      : "";
    const retiredHTML = retiredEntries.length
      ? '<details class="retired-partitions" aria-label="Retired partition history"><summary><span>Retired / history</span><span class="inactive-count">' + retiredEntries.length + '</span></summary><div class="retired-partition-list">' + retiredEntries.map(([name, account]) => helpers.renderAccountDetail(name, account)).join("") + '</div></details>'
      : "";
    return {
      selectedAccount: normalizedAccount,
      accountNames,
      accountFilters,
      totalBalance: helpers.formatMoney(aggregate.total),
      totalCashBalance: helpers.formatMoney(aggregate.cash),
      totalDigitalBalance: helpers.formatMoney(aggregate.digital),
      accountCount: activeEntries.length + (activeEntries.length === 1 ? " partition" : " partitions"),
      transactionCount: totalTransactionCount.toLocaleString() + (totalTransactionCount === 1 ? " transaction" : " transactions"),
      accountGridHTML: activeEntries.length
        ? activeEntries.map(([name, account]) => helpers.renderAccountCard(name, account)).join("")
        : visibleEntries.length ? noActiveHTML : hiddenEntries.length ? noVisibleHTML : retiredEntries.length ? noActiveHTML : noPartitionsHTML,
      accountNameListHTML: accountNames.map(name => '<option value="' + helpers.escapeHTML(name) + '"></option>').join(""),
      allAccountsHTML: accountEntries.length
        ? activeEntries.map(([name, account]) => helpers.renderAccountDetail(name, account)).join("") + inactiveHTML + hiddenHTML + retiredHTML
        : noPartitionsHTML,
      recentTransactionsHTML: recent.length
        ? recent.map(item => helpers.renderTransaction(item, false)).join("")
        : '<div class="empty-state">Your transactions will appear here after your first entry.</div>'
    };
  }

  export interface PartitionDetailAccount {
    displayName: string;
    total: number;
    cash: number;
    digital: number;
    counts: readonly number[];
    transactionCount?: number;
    lastActivityAt?: string;
    isHidden?: boolean;
    isRetired?: boolean;
  }

  export interface PartitionDetailViewModel {
    name: string;
    balance: string;
    cashBalance: string;
    digitalBalance: string;
    denominationsHTML: string;
    activityHTML: string;
    seeAllHidden: boolean;
  }

  export function buildPartitionDetailView(
    selectedPartition: string,
    account: PartitionDetailAccount | null,
    transactions: readonly ViewTransaction[],
    helpers: Pick<ViewHelpers, "denominations" | "formatMoney"> & {
      renderPartitionActivity(item: ViewTransaction, accountName: string): string;
    }
  ): PartitionDetailViewModel {
    if (!account) {
      return {
        name: "Partition unavailable",
        balance: helpers.formatMoney(0),
        cashBalance: "Cash " + helpers.formatMoney(0),
        digitalBalance: "Digital " + helpers.formatMoney(0),
        denominationsHTML: '<p class="composition-empty">This partition is no longer in the ledger.</p>',
        activityHTML: '<div class="empty-state">No activity available.</div>',
        seeAllHidden: true
      };
    }
    const denominationHTML = account.counts.map((count, index) => count
      ? '<span>' + count.toLocaleString() + ' × ₱' + helpers.denominations[index] + '</span>'
      : '').filter(Boolean).join('');
    const activity = [...transactions].reverse().filter(item => item.entries.some(entry => entry.account === selectedPartition));
    return {
      name: account.displayName,
      balance: helpers.formatMoney(account.total),
      cashBalance: "Cash " + helpers.formatMoney(account.cash),
      digitalBalance: "Digital " + helpers.formatMoney(account.digital),
      denominationsHTML: denominationHTML || '<p class="composition-empty">No physical cash recorded.</p>',
      activityHTML: activity.length
        ? activity.slice(0, 20).map(item => helpers.renderPartitionActivity(item, selectedPartition)).join('')
        : '<div class="empty-state">No transactions for this partition yet.</div>',
      seeAllHidden: !activity.length
    };
  }

  export interface CashReconciliationControls {
    accountsHTML: string;
    denominationsHTML: string;
  }

  export function renderReconciliationControls(
    accounts: readonly { account: string; displayName: string }[],
    denominations: readonly number[],
    escapeHTML: (value: unknown) => string
  ): CashReconciliationControls {
    return {
      accountsHTML: accounts.map(item => '<option value="' + escapeHTML(item.account) + '">' + escapeHTML(item.displayName) + '</option>').join(""),
      denominationsHTML: denominations.map(value => '<label class="denom-field">₱' + value + '<input type="number" min="0" step="1" inputmode="numeric" data-count-denom="' + value + '" placeholder="Count"></label>').join("")
    };
  }

  export interface LedgerRecord {
    id: string;
    date: string;
    description: string;
    entries: Array<{ account: string; displayName?: string }>;
    imported?: boolean;
    sourceRow?: number;
    createdAt?: string;
  }

  export interface LedgerViewModel {
    summary: string;
    html: string;
    moreHidden: boolean;
    moreText: string;
  }

  export function buildLedgerView(
    transactions: readonly LedgerRecord[],
    query: string,
    startDate: string,
    endDate: string,
    selectedAccount: string,
    limit: number,
    helpers: {
      matchesDateRange(value: string, start: string, end: string): boolean;
      renderTransaction(item: LedgerRecord, actions: boolean): string;
      transactionDateKey?(value: string): string;
      formatDateHeading?(key: string): string;
    }
  ): LedgerViewModel {
    const filtered = [...transactions].sort((a, b) => {
      if (a.imported !== b.imported) return a.imported ? -1 : 1;
      if (a.imported && b.imported) return (a.sourceRow || 0) - (b.sourceRow || 0);
      return Date.parse(String(a.createdAt || 0)) - Date.parse(String(b.createdAt || 0));
    }).reverse().filter(item => {
      const accountMatch = selectedAccount === "all" || item.entries.some(entry => entry.account === selectedAccount);
      const textMatch = !query || item.description.toLowerCase().includes(query) || item.entries.some(entry => String(entry.displayName || entry.account).toLowerCase().includes(query));
      const dateMatch = helpers.matchesDateRange(item.date, startDate, endDate);
      return accountMatch && textMatch && dateMatch;
    });
    const displayed = filtered.slice(0, limit);
    const groups = new Map<string, LedgerRecord[]>();
    for (const item of displayed) {
      const key = helpers.transactionDateKey ? helpers.transactionDateKey(item.date) : String(item.date || "");
      const group = groups.get(key) || [];
      group.push(item);
      groups.set(key, group);
    }
    const orderedKeys = [...groups.keys()].sort((a, b) => {
      if (!a) return 1;
      if (!b) return -1;
      return b.localeCompare(a);
    });
    const html = orderedKeys.map(key => {
      const heading = helpers.formatDateHeading ? helpers.formatDateHeading(key) : key || "Date unavailable";
      const rows = (groups.get(key) || []).map(item => helpers.renderTransaction(item, true)).join("");
      return '<section class="ledger-day-group"><h3 class="ledger-day-heading" data-date="' + key + '">' + heading + '</h3><div class="ledger-day-items">' + rows + '</div></section>';
    }).join("");
    return {
      summary: Math.min(filtered.length, limit).toLocaleString() + " of " + filtered.length.toLocaleString() + (filtered.length === 1 ? " transaction shown" : " transactions shown"),
      html: filtered.length ? html : '<div class="empty-state">No matching transactions.</div>',
      moreHidden: filtered.length <= limit,
      moreText: "Load more (" + Math.max(0, filtered.length - limit).toLocaleString() + " remaining)"
    };
  }

}

(globalThis as typeof globalThis & { WalletView: typeof WalletView }).WalletView = WalletView;
