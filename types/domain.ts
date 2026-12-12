/**
 * Compile-time descriptions of the existing persisted wallet data.
 * These types do not replace runtime validation of IndexedDB, imports, or backups.
 */

export const DENOMINATIONS = [1000, 500, 200, 100, 50, 20, 10, 5, 1] as const;

export type Denomination = (typeof DENOMINATIONS)[number];
export type PartitionName = string;

export type DenominationCounts = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number
];

export interface Movement {
  account: PartitionName;
  counts: DenominationCounts;
  digital: number;
  amount: number;
  sourceAmount?: number;
  [sourceMetadata: string]: unknown;
}

export interface TransactionRecord {
  id: string;
  date: string;
  description: string;
  entries: Movement[];
  imported?: boolean;
  createdAt?: string;
  sourceRow?: number;
  sourceNetAmount?: number;
}

export type BackupMovementTuple = [number, DenominationCounts, number, number | null];
export type BackupTransactionTuple = [
  string, string, string, 0 | 1 | 2, string | null, number | null, number | null, BackupMovementTuple[]
];
export interface WalletBackupV2 {
  app: "Wallet Money Tracker";
  version: 2;
  exportedAt: string;
  accounts: string[];
  transactions: BackupTransactionTuple[];
}

export interface LegacyImportMetadata {
  importedAt: string;
  count: number;
  source: string;
}

export interface DenominationReconciliation {
  denomination: Denomination;
  expected: number;
  counted: number;
  difference: number;
}

export interface CashReconciliation {
  expectedTotal: number;
  countedTotal: number;
  variance: number;
  differences: number[];
  denominationDetails: DenominationReconciliation[];
}

export type DigitalTransferMovements = [Movement, Movement];
