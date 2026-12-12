import {
  DENOMINATIONS
} from "../../types/domain";
import type {
  CashReconciliation,
  DigitalTransferMovements,
  Movement,
  TransactionRecord,
  WalletBackupV2
} from "../../types/domain";

const counts = [0, 0, 0, 0, 1, 0, 0, 0, 0] as const;

const movement = {
  account: "Everyday wallet",
  counts: [...counts],
  digital: 12.5,
  amount: 62.5
} satisfies Movement;

const transaction = {
  id: "synthetic-transaction",
  date: "2026-12-12",
  description: "Synthetic opening balance",
  entries: [movement],
  imported: false,
  createdAt: "2026-12-12T00:00:00.000Z"
} satisfies TransactionRecord;

const backup = {
  app: "Wallet Money Tracker",
  version: 2,
  exportedAt: "2026-12-12T00:00:00.000Z",
  accounts: ["Everyday wallet"],
  transactions: [[
    transaction.id, transaction.date, transaction.description, 1, transaction.createdAt!, null, null,
    [[0, [...counts], 12.5, null]]
  ]]
} satisfies WalletBackupV2;

const transfer = [
  { account: "Source", counts: [...counts], digital: -10, amount: -10 },
  { account: "Destination", counts: [...counts], digital: 10, amount: 10 }
] satisfies DigitalTransferMovements;

const reconciliation = {
  expectedTotal: 50,
  countedTotal: 50,
  variance: 0,
  differences: [0, 0, 0, 0, 0, 0, 0, 0, 0],
  denominationDetails: [
    { denomination: 50, expected: 1, counted: 1, difference: 0 }
  ]
} satisfies CashReconciliation;

const migratedReconciliation: CashReconciliation = WalletDomain.calculateCashReconciliation(
  Array(9).fill(0),
  Array(9).fill(0),
  [...DENOMINATIONS]
);

// Keep the representative shapes visible to the compiler without emitting runtime code.
const migratedLegacyImport = WalletDomain.parseLegacyTSV("Synthetic\\nHeader\\n", [...DENOMINATIONS]);
const migratedLocalDate: string = WalletDomain.localDateString(new Date());
const migratedSuggestions: string[] = WalletDomain.getRecentDescriptions([transaction]);
const migratedFormattedMoney: string = WalletDomain.formatMoney(123.45);
const migratedSignedMoney: string = WalletDomain.signedMoney(-123.45);
const migratedEscapedHTML: string = WalletDomain.escapeHTML("<wallet>");
const migratedDateKey: string = WalletDomain.transactionDateKey(transaction.date);
const migratedDateFilter: boolean = WalletDomain.matchesDateRange(transaction.date, "2026-01-01", "2026-12-31");
const migratedOrderedTransactions: TransactionRecord[] = WalletDomain.sortTransactions([transaction]);
const migratedBackupValidation: TransactionRecord[] = WalletDomain.validateBackup(backup, [...DENOMINATIONS]);
const migratedRestorePlan = WalletDomain.planBackupRestore([transaction], migratedBackupValidation);
const migratedStableSerialization: string | undefined = WalletDomain.stableSerialize(transaction);
const migratedValidation: TransactionRecord = WalletDomain.validateTransactionRecord(transaction, [...DENOMINATIONS]);
const migratedDigitalTransfer: DigitalTransferMovements = WalletDomain.buildDigitalTransfer("Source", "Destination", 10, [...DENOMINATIONS]);
const migratedMovementMode: "digital" | "cash" | "mixed" = WalletDomain.inferMovementMode(movement);
const migratedAccountComposition = WalletDomain.getAccountComposition([transaction], [...DENOMINATIONS]);
const migratedTotalComposition = WalletDomain.getTotalComposition([transaction], [...DENOMINATIONS]);
const migratedNumeric: number = WalletDomain.numeric("12.5");
const migratedMoneyNumber: number = WalletDomain.moneyNumber("(₱1,234.56)");
const migratedEntryAmount: number = WalletDomain.entryAmount(movement, [...DENOMINATIONS]);
const migratedTransactionNet: number = WalletDomain.transactionNet(transaction, [...DENOMINATIONS]);

void migratedReconciliation;
void migratedLegacyImport;
void migratedLocalDate;
void migratedSuggestions;
void migratedFormattedMoney;
void migratedSignedMoney;
void migratedEscapedHTML;
void migratedDateKey;
void migratedDateFilter;
void migratedOrderedTransactions;
void migratedBackupValidation;
void migratedRestorePlan;
void migratedStableSerialization;
void migratedValidation;
void migratedDigitalTransfer;
void migratedMovementMode;
void migratedAccountComposition;
void migratedTotalComposition;
void migratedNumeric;
void migratedMoneyNumber;
void migratedEntryAmount;
void migratedTransactionNet;
void backup;
void transfer;
void reconciliation;
