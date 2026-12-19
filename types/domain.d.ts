/**
 * Compile-time descriptions of the existing persisted wallet data.
 * These types describe the persisted ledger and its accounting operations.
 */

export declare const DENOMINATIONS: readonly [1000, 500, 200, 100, 50, 20, 10, 5, 1];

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
  /** Canonical internal partition identity. */
  account: PartitionName;
  /** Original user-facing label, preserving spelling and punctuation. */
  displayName: string;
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
