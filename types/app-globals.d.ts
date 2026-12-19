/// <reference path="./domain.d.ts" />

type AppTransaction = import("./domain").TransactionRecord;
type AppMovement = import("./domain").Movement;

interface AppElement extends HTMLElement {
  value: string;
  checked: boolean;
  disabled: boolean;
  close(): void;
  showModal(): void;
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
  function inferMovementMode(entry: AppMovement): "cash" | "digital" | "mixed";
  function validateTransactionRecord(item: unknown): AppTransaction;
  function mergeEditedTransaction(current: AppTransaction, description: string, date: string, entries: readonly AppMovement[]): AppTransaction;
  function createTransactionRecord(id: string, date: string, description: string, entries: readonly AppMovement[], createdAt: string): AppTransaction;
  function buildDigitalTransfer(source: unknown, destination: unknown, amount: unknown): AppMovement[] | null;
  interface AccountComposition { displayName: string; counts: number[]; cash: number; digital: number; total: number; transactionCount: number; type: "physical" | "digital" | "mixed"; isHidden: boolean; isRetired: boolean; }
  interface TotalComposition { counts: number[]; cash: number; digital: number; total: number; }
  interface CashReconciliation { expectedTotal: number; countedTotal: number; variance: number; differences: number[]; denominationDetails: Array<{denomination:number;expected:number;counted:number;difference:number}>; }
}
declare namespace WalletStorage {
  interface AccountSummary { account: string; displayName: string; transactionCount: number; counts: number[]; digitalCents: number; }
  interface PartitionRecord { account: string; displayName: string; type: "physical" | "digital" | "mixed"; isHidden: boolean; isRetired: boolean; }
  interface PersistenceStatus { persisted: boolean; }
  interface ApplyReconciliationInput { operationId: string; expected: unknown; countedCounts: readonly number[]; countedDigitalCents: number; date: string; createdAt: string; }
  interface ApplyReconciliationResult { status: "applied" | "already_applied"; transactionId: string; }
  function openDatabase(dateKeyResolver: (value: unknown) => string): Promise<void>;
  function getAllTransactions(): Promise<AppTransaction[]>;
  function saveTransaction(item: AppTransaction): Promise<void>;
  function getRecentTransactions<T extends { id: string }>(limit: number): Promise<T[]>;
  function getRecentTransactionsByAccount<T extends { id: string }>(account: string, limit: number): Promise<T[]>;
  function getTransactionsByDateRange<T extends { id: string }>(start: string, end: string, account: string | undefined, limit: number): Promise<{records:T[];total:number}>;
  function searchTransactions<T extends { id: string }>(query: string, limit: number, account?: string, start?: string, end?: string): Promise<{records:T[];total:number}>;
  function getAccountSummaries(): Promise<AccountSummary[]>;
  function getPartitions(): Promise<PartitionRecord[]>;
  function getTransactionCount(): number;
  function createPartition(name: string, type: "physical" | "digital" | "mixed"): Promise<PartitionRecord>;
  function updatePartition(account: string, changes: {type?:"physical"|"digital"|"mixed";isHidden?:boolean}): Promise<PartitionRecord>;
  function retirePartition(account: string): Promise<PartitionRecord>;
  function reactivatePartition(account: string): Promise<PartitionRecord>;
  function applyReconciliation(input: ApplyReconciliationInput): Promise<ApplyReconciliationResult>;
  function deleteTransaction(id: string): Promise<void>;
  function restoreDeletedTransaction(item: AppTransaction): Promise<void>;
  function requestPersistentStorage(): Promise<PersistenceStatus>;
}
declare namespace WalletView {
  function renderDescriptionSuggestions(descriptions: readonly string[], escapeHTML: (value: unknown) => string): string;
  function renderAccountDetail(name: string, account: WalletDomain.AccountComposition, helpers: unknown): string;
  function renderAccountCard(name: string, account: WalletDomain.AccountComposition, helpers: unknown): string;
  function renderPartitionActivity(item: AppTransaction, accountKey: string, helpers: unknown): string;
  function buildPartitionDetailView(name: string, account: WalletDomain.AccountComposition | null, transactions: readonly AppTransaction[], helpers: unknown): {name:string;balance:string;cashBalance:string;digitalBalance:string;denominationsHTML:string;activityHTML:string;seeAllHidden:boolean};
  function renderTransaction(item: AppTransaction, actions: boolean, helpers: unknown): string;
  function renderMovementTemplate(account: string, helpers: unknown): string;
  function renderAccountFilters(accounts: readonly WalletStorage.AccountSummary[], selected: string, escapeHTML: (value: unknown) => string): string;
  function buildDashboardViewModel(accounts: Readonly<Record<string, WalletDomain.AccountComposition>>, aggregate: WalletDomain.TotalComposition, recent: readonly AppTransaction[], selectedAccount: string, helpers: unknown, totalTransactionCount?: number): {selectedAccount:string;accountFilters:WalletStorage.AccountSummary[];totalBalance:string;totalCashBalance:string;totalDigitalBalance:string;accountCount:string;transactionCount:string;accountGridHTML:string;accountNameListHTML:string;allAccountsHTML:string;recentTransactionsHTML:string};
  function buildPartitionDetailView(name: string, account: unknown, transactions: readonly AppTransaction[], helpers: unknown): {html:string};
  function buildLedgerView(transactions: readonly AppTransaction[], query: string, start: string, end: string, selected: string, count: number, helpers: unknown): {html:string};
}
declare namespace WalletMovementForm {
  interface MovementFormValue extends AppMovement {}
  function addMovementRow(rows: HTMLElement, account: string, helpers: unknown): HTMLElement;
  function updateMovementTotals(rows: HTMLElement, helpers: unknown): void;
  function readMovement(card: HTMLElement, helpers: unknown): MovementFormValue;
}
declare namespace WalletUIController {
  interface ToastAction { label: string; onClick: () => void; }
  function showScreen(screenId: string, getLocalDate: () => string): void;
  function toast(message: string, action?: ToastAction | null): void;
}
declare namespace WalletReconciliationController {
  interface Dependencies {
    denominations: readonly number[];
    getAccountComposition(): Readonly<Record<string, WalletDomain.AccountComposition>>;
    escapeHTML(value: unknown): string;
    formatMoney(value: number): string;
    toast(message: string): void;
    applyReconciliation(input: WalletStorage.ApplyReconciliationInput): Promise<WalletStorage.ApplyReconciliationResult>;
    refreshState(): Promise<void>;
  }
  function refresh(dependencies: Dependencies): void;
  function open(account: string, dependencies: Dependencies): void;
}
declare namespace WalletTransactionController {
  interface Controller {
    getTransaction(id: string): Promise<AppTransaction | null>;
    createTransaction(input: {date: unknown; description: unknown; movements: readonly AppMovement[]}): Promise<AppTransaction>;
    editTransaction(id: string, description: unknown, date: unknown, movements: readonly AppMovement[]): Promise<AppTransaction | null>;
    deleteTransaction(id: string): Promise<AppTransaction | null>;
    restoreDeletedTransaction(item: unknown): Promise<void>;
    prepareGuidedTransfer(source: unknown, destination: unknown, amount: unknown, currentMovements: readonly AppMovement[]): readonly AppMovement[] | null;
  }
  function create(dependencies: unknown): Controller;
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
