/// <reference path="./domain.d.ts" />
/// <reference path="./transaction-controller.d.ts" />

type AppTransaction = import("./domain").TransactionRecord;
type AppMovement = import("./domain").Movement;

interface AppElement extends HTMLElement {
  value: string;
  checked: boolean;
  disabled: boolean;
  open: boolean;
  options: HTMLOptionsCollection;
  reset(): void;
  focus(options?: FocusOptions): void;
  close(): void;
  showModal(): void;
  querySelector<E extends Element = AppElement>(selectors: string): E | null;
  querySelectorAll<E extends Element = AppElement>(selectors: string): NodeListOf<E>;
}

declare const module: { exports: Record<string, unknown> };
declare function require(path: "./domain.js"): typeof WalletDomain;
declare function require(path: "./storage.js"): typeof WalletStorage;
declare function require(path: "./transaction-controller.js"): typeof WalletTransactionController;

interface GlobalThis {
  WalletDomain: typeof WalletDomain;
  WalletStorage: typeof WalletStorage;
  WalletView: typeof WalletView;
  WalletMovementForm: typeof WalletMovementForm;
  WalletUIController: typeof WalletUIController;
  WalletReconciliationController: typeof WalletReconciliationController;
  WalletTransactionController: typeof WalletTransactionController;
  WalletPartitionManagementController: typeof WalletPartitionManagementController;
  WalletHistoryNavigationController: typeof WalletHistoryNavigationController;
  WalletLedgerQueryController: typeof WalletLedgerQueryController;
}

declare namespace WalletDomain {
  function sortTransactions<T extends { date: string; id: string }>(records: readonly T[]): T[];
  function moneyNumber(value: unknown): number;
  function numeric(value: unknown): number;
  function entryAmount(entry: AppMovement, denominations: readonly number[]): number;
  function transactionNet(item: AppTransaction, denominations: readonly number[]): number;
  function canonicalPartitionKey(value: unknown): string;
  function validatePartitionName(value: unknown): { account: string; displayName: string };
  function validateMovementType(type: unknown, entry: unknown): void;
  function localDateString(date?: Date): string;
  function transactionDateKey(value: unknown): string;
  function matchesDateRange(value: unknown, start?: string, end?: string): boolean;
  function formatMoney(value: number): string;
  function signedMoney(value: number): string;
  function escapeHTML(value: unknown): string;
  function getAccountComposition(records: readonly AppTransaction[], denominations: readonly number[]): Record<string, AccountComposition>;
  function getTotalComposition(records: readonly AppTransaction[], denominations: readonly number[]): TotalComposition;
  function getRecentDescriptions(records: readonly AppTransaction[], limit?: number): string[];
  function calculateCashReconciliation(expected: unknown, counted: unknown, denominations: readonly number[]): CashReconciliation;
  function goalOccurrenceDates(startDate: string, targetDate: string, schedule: {frequency:"none"|"daily"|"weekly"|"monthly";weekday?:number;monthDay?:number}): string[];
  function calculateGoalRecovery(targetCents:number,savedCents:number,occurrenceDates:readonly string[],paidDates:ReadonlySet<string>,today:string,preferredCents?:number): {occurrenceDates:string[];dueDates:string[];futureDates:string[];nextDueDate:string|null;remainingCents:number;perOccurrenceCents:number;catchUpCents:number;spreadCents:number;onTrack:boolean;missedDates:string[];nextCents:number;upcomingDates:string[]};
  function inferMovementMode(entry: AppMovement): "cash" | "digital" | "mixed";
  function validateTransactionRecord(item: unknown, denominations: readonly number[]): AppTransaction;
  function mergeEditedTransaction(current: AppTransaction, description: string, date: string, entries: readonly AppMovement[], denominations: readonly number[]): AppTransaction;
  function createTransactionRecord(id: string, date: string, description: string, entries: readonly AppMovement[], createdAt: string, denominations: readonly number[]): AppTransaction;
  function buildDigitalTransfer(source: unknown, destination: unknown, amount: unknown, denominations: readonly number[]): AppMovement[] | null;
  interface AccountComposition { displayName: string; counts: number[]; cash: number; digital: number; total: number; }
  interface TotalComposition { cash: number; digital: number; total: number; }
  interface CashReconciliation { expectedTotal: number; countedTotal: number; variance: number; differences: number[]; denominationDetails: Array<{denomination:number;expected:number;counted:number;difference:number}>; }
}
declare namespace WalletApp {
  interface AccountComposition extends WalletDomain.AccountComposition {
    transactionCount: number;
    lastActivityAt: string;
    type: "physical" | "digital" | "mixed";
    isHidden: boolean;
    isRetired: boolean;
    goal?: WalletStorage.PartitionGoalConfig;
  }
  interface TotalComposition extends WalletDomain.TotalComposition {
    counts: number[];
  }
}
declare namespace WalletStorage {
  interface AccountSummary { account: string; displayName: string; transactionCount: number; counts: number[]; digitalCents: number; }
  interface PartitionGoalConfig { targetCents:number; targetDate:string; schedule:{frequency:"none"|"daily"|"weekly"|"monthly";weekday?:number;monthDay?:number}; preferredCents:number; reminderTime:string; createdDate:string; paused:boolean; }
  interface PartitionRecord { account: string; displayName: string; type: "physical" | "digital" | "mixed"; isHidden: boolean; isRetired: boolean; goal?:PartitionGoalConfig; }
  interface PersistenceStatus { persisted: boolean; }
  function openDatabase(dateKeyResolver: (value: unknown) => string): Promise<void>;
  function getAllTransactions(): Promise<AppTransaction[]>;
  function saveTransaction(item: AppTransaction, goalUpdates?: Array<{account:string;goal:PartitionGoalConfig|null}>): Promise<void>;
  function getRecentTransactions<T extends { id: string } = AppTransaction>(limit: number): Promise<T[]>;
  function getRecentTransactionsByAccount<T extends { id: string } = AppTransaction>(account: string, limit: number): Promise<T[]>;
  function getTransactionsByDateRange<T extends { id: string } = AppTransaction>(start: string, end: string, account: string | undefined, limit: number): Promise<{records:T[];total:number}>;
  function searchTransactions<T extends { id: string } = AppTransaction>(query: string, limit: number, account?: string, start?: string, end?: string): Promise<{records:T[];total:number}>;
  function getAccountSummaries(): Promise<AccountSummary[]>;
  function getPartitions(): Promise<PartitionRecord[]>;
  function getTransactionCount(): Promise<number>;
  function getTransaction<T extends {id:string}>(id:string): Promise<T | undefined>;
  function createPartition(name: unknown, type: "physical" | "digital" | "mixed"): Promise<PartitionRecord>;
  function updatePartition(account: string, changes: {type?:"physical"|"digital"|"mixed";isHidden?:boolean}): Promise<PartitionRecord>;
  function setPartitionGoal(account:string, goal:PartitionGoalConfig|null):Promise<PartitionRecord>;
  function retirePartition(account: string): Promise<PartitionRecord>;
  function reactivatePartition(account: string): Promise<PartitionRecord>;
  function deleteTransaction(id: string): Promise<void>;
  function restoreDeletedTransaction(item: AppTransaction): Promise<void>;
  function requestPersistentStorage(): Promise<PersistenceStatus>;
}
declare namespace WalletView {
  function sortPartitionEntries<T extends { displayName: string; total: number; transactionCount?: number; lastActivityAt?: string }>(entries: readonly (readonly [string, T])[]): Array<readonly [string, T]>;
  function renderDescriptionSuggestions(descriptions: readonly string[], escapeHTML: (value: unknown) => string): string;
  function renderAccountDetail(name: string, account: WalletApp.AccountComposition, helpers: unknown): string;
  function renderAccountCard(name: string, account: WalletDomain.AccountComposition, helpers: unknown): string;
  function renderPartitionActivity(item: AppTransaction, accountKey: string, helpers: unknown): string;
  function buildPartitionDetailView(name: string, account: WalletApp.AccountComposition | null, transactions: readonly AppTransaction[], helpers: unknown): {name:string;balance:string;cashBalance:string;digitalBalance:string;denominationsHTML:string;activityHTML:string;seeAllHidden:boolean};
  function renderTransaction(item: AppTransaction, actions: boolean, helpers: unknown): string;
  function renderMovementTemplate(account: string, helpers: unknown): string;
  function renderAccountFilters(accounts: readonly {account:string;displayName:string}[], selected: string, escapeHTML: (value: unknown) => string): string;
  function buildDashboardViewModel(accounts: Readonly<Record<string, WalletApp.AccountComposition>>, aggregate: WalletApp.TotalComposition, recent: readonly AppTransaction[], selectedAccount: string, helpers: unknown, totalTransactionCount?: number): {selectedAccount:string;accountFilters:WalletStorage.AccountSummary[];totalBalance:string;totalCashBalance:string;totalDigitalBalance:string;accountCount:string;transactionCount:string;accountGridHTML:string;accountNameListHTML:string;allAccountsHTML:string;recentTransactionsHTML:string};
  function buildPartitionDetailView(name: string, account: unknown, transactions: readonly AppTransaction[], helpers: unknown): {html:string};
  function buildLedgerView(transactions: readonly AppTransaction[], query: string, start: string, end: string, selected: string, count: number, helpers: unknown): {html:string};
}
declare namespace WalletMovementForm {
  interface MovementFormValue extends AppMovement {}
  function addMovementRow(rows: HTMLElement, account: string, helpers: unknown): AppElement;
  function updateMovementTotals(rows: HTMLElement, totalElement: HTMLElement, helpers: unknown): void;
  function readMovement(card: HTMLElement, helpers: unknown): MovementFormValue;
}
declare namespace WalletUIController {
  interface ToastAction { label: string; run: () => unknown; }
  function showScreen(screenId: string, getLocalDate: () => string): void;
  function installEdgeNavigation(navigate: (screenId: string) => void): void;
  function toast(message: string, action?: ToastAction | null): void;
}
declare namespace WalletReconciliationController {
  interface ReconciliationAccountComposition {
    displayName: string;
    total: number;
    transactionCount?: number;
    lastActivityAt?: string;
    counts: number[];
    digital: number;
    type: "physical" | "digital" | "mixed";
    isRetired?: boolean;
  }
  interface CorrectionMovementResult {
    description: string;
    movement: import("./domain").Movement | null;
    beforeTotalCents: number;
    afterTotalCents: number;
    deltaTotalCents: number;
  }
  interface Dependencies {
    denominations: readonly import("./domain").Denomination[];
    getAccountComposition(): Readonly<Record<string, ReconciliationAccountComposition>>;
    escapeHTML(value: unknown): string;
    formatMoney(value: number): string;
    toast(message: string): void;
    hasCorrection(account: string): boolean;
    addCorrection(movement: import("./domain").Movement | null, account: string, description: string): void;
  }
  function parseDigitalCents(raw: string): number;
  function buildCorrectionMovement(input: { account: string; displayName: string; expectedCounts: readonly number[]; countedCounts: readonly number[]; expectedDigitalCents: number; countedDigitalCents: number; denominations: readonly import("./domain").Denomination[] }): CorrectionMovementResult;
  function refresh(dependencies: Dependencies): void;
  function open(account: string, dependencies: Dependencies): void;
  function close(): void;
  function handleAction(event: Event, dependencies: Dependencies): void;
}
declare namespace WalletPartitionManagementController {
  interface Dependencies {
    getPartitions(): readonly WalletStorage.PartitionRecord[];
    createPartition(name: unknown, type: "physical" | "digital" | "mixed"): Promise<unknown>;
    updatePartition(account: string, changes: {type?:"physical"|"digital"|"mixed";isHidden?:boolean}): Promise<unknown>;
    refreshState(): Promise<void>;
    toast(message: string): void;
    setError(message: string): void;
    clearNewPartitionName(): void;
    focusNewPartitionName(): void;
  }
  function createManagedPartition(name: unknown, type: unknown, dependencies: Dependencies): Promise<void>;
  function updateManagedPartitionType(account: string, nextType: unknown, select: {value:string}, dependencies: Dependencies): Promise<void>;
  function toggleManagedPartitionVisibility(account: string, dependencies: Dependencies): Promise<void>;
}
declare namespace WalletHistoryNavigationController {
  type HistoryPeriod = "day" | "week" | "month";
  interface DateRange { start: string; end: string; month: string; activePeriod: HistoryPeriod | null; }
  function rangeForPeriod(period: HistoryPeriod, now?: Date): DateRange;
  function rangeForMonth(value: string): DateRange | null;
  function shiftMonth(value: string, offset: number, now?: Date): string | null;
  function navigationFromCustomRange(start: string, end: string): {month:string;activePeriod:null};
}
declare namespace WalletLedgerQueryController {
  interface LedgerQueryRequest {query:string;startLabel:string;endLabel:string;account:string|undefined;limit:number;revision:number;}
  interface LedgerQueryResults<T> {kind:"results";records:T[];total:number;revision:number;}
  interface InvalidDateRange {kind:"invalid-range";message:string;revision:number;}
  type LedgerQueryOutcome<T> = LedgerQueryResults<T> | InvalidDateRange;
  interface Dependencies<T> {
    toDateKey(label:string):string;
    searchTransactions(query:string,limit:number,account:string|undefined,start?:string,end?:string):Promise<{records:T[];total:number}>;
    getTransactionsByDateRange(start:string,end:string,account:string|undefined,limit:number):Promise<{records:T[];total:number}>;
    getRecentTransactionsByAccount(account:string,limit:number):Promise<T[]>;
    getRecentTransactions(limit:number):Promise<T[]>;
    getAccountTransactionCount(account:string):number;
    getTotalTransactionCount():number;
  }
  function queryLedger<T>(request:LedgerQueryRequest,dependencies:Dependencies<T>):Promise<LedgerQueryOutcome<T>>;
  function isCurrentRevision(result:LedgerQueryOutcome<unknown>,currentRevision:number):boolean;
}
