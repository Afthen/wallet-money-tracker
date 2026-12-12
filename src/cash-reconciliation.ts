namespace WalletDomain {
  type Denomination = 1000 | 500 | 200 | 100 | 50 | 20 | 10 | 5 | 1;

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

  export function numeric(value: unknown): number {
    const number = Number(String(value ?? "").trim());
    return Number.isFinite(number) ? number : 0;
  }

  export function moneyNumber(value: unknown): number {
    const raw = String(value ?? "").trim();
    if (!raw || raw === "—" || raw === "-") return 0;
    const negative = /\(.*\)/.test(raw) || /^-/.test(raw);
    const number = Number(raw.replace(/[₱,\s()]/g, ""));
    return Number.isFinite(number) ? (negative ? -Math.abs(number) : number) : 0;
  }

  const asFiniteNumber = (value: unknown): number => {
    const number = Number(String(value ?? "").trim());
    return Number.isFinite(number) ? number : 0;
  };

  export function calculateCashReconciliation(
    expectedCounts: unknown,
    countedCounts: unknown,
    denominations: readonly Denomination[]
  ): CashReconciliation {
    if (!Array.isArray(expectedCounts) || expectedCounts.length !== denominations.length ||
        !Array.isArray(countedCounts) || countedCounts.length !== denominations.length) {
      throw new Error("A cash count must include all nine denominations.");
    }

    const expectedValues = expectedCounts as unknown[];
    const countedValues = countedCounts as unknown[];
    const counted = countedValues.map(value => {
      const number = typeof value === "number" ? value : Number(String(value ?? "").trim());
      if (!Number.isSafeInteger(number) || number < 0) {
        throw new Error("Counted cash must use non-negative whole numbers.");
      }
      return number;
    });
    const expected = expectedValues.map(asFiniteNumber);
    const expectedTotal = expected.reduce((sum, count, index) => sum + count * denominations[index]!, 0);
    const countedTotal = counted.reduce((sum, count, index) => sum + count * denominations[index]!, 0);
    const differences = counted.map((count, index) => count - expected[index]!);
    const denominationDetails = differences.map((difference, index) => ({
      denomination: denominations[index]!,
      expected: expected[index]!,
      counted: counted[index]!,
      difference
    }));
    return { expectedTotal, countedTotal, variance: countedTotal - expectedTotal, differences, denominationDetails };
  }
  export interface MovementLike {
    counts?: unknown;
    digital?: unknown;
  }

  export interface TransactionLike {
    entries: MovementLike[];
  }

  export function entryAmount(entry: MovementLike, denominations: readonly Denomination[]): number {
    const counts: unknown[] = Array.isArray(entry.counts) ? entry.counts : [];
    return counts.reduce<number>(
      (sum, count, index) => sum + asFiniteNumber(count) * denominations[index]!,
      0
    ) + asFiniteNumber(entry.digital);
  }

  export function transactionNet(item: TransactionLike, denominations: readonly Denomination[]): number {
    return item.entries.reduce((sum, entry) => sum + entryAmount(entry, denominations), 0);
  }
  export interface AccountMovementLike extends MovementLike {
    account: string;
  }

  export interface AccountTransactionLike {
    entries: AccountMovementLike[];
  }

  export interface AccountComposition {
    counts: number[];
    digital: number;
    cash: number;
    total: number;
  }

  export interface TotalComposition {
    cash: number;
    digital: number;
    total: number;
  }

  export function getAccountComposition(
    records: readonly AccountTransactionLike[],
    denominations: readonly Denomination[]
  ): Record<string, AccountComposition> {
    const accounts = Object.create(null) as Record<string, AccountComposition>;
    records.forEach(item => item.entries.forEach(entry => {
      const account = accounts[entry.account] ?? (accounts[entry.account] = {
        counts: Array(denominations.length).fill(0),
        digital: 0,
        cash: 0,
        total: 0
      });
      const counts: unknown[] = Array.isArray(entry.counts) ? entry.counts : [];
      counts.forEach((count, index) => {
        if (index < denominations.length) account.counts[index] = account.counts[index]! + numeric(count);
      });
      account.digital += numeric(entry.digital);
    }));
    Object.values(accounts).forEach(account => {
      account.cash = account.counts.reduce((sum, count, index) => sum + count * denominations[index]!, 0);
      account.total = account.cash + account.digital;
    });
    return accounts;
  }

  export function getTotalComposition(
    records: readonly AccountTransactionLike[],
    denominations: readonly Denomination[]
  ): TotalComposition {
    const accounts = Object.values(getAccountComposition(records, denominations));
    const cash = accounts.reduce((sum, account) => sum + account.cash, 0);
    const digital = accounts.reduce((sum, account) => sum + account.digital, 0);
    return { cash, digital, total: cash + digital };
  }

  export type DenominationCountTuple = [number, number, number, number, number, number, number, number, number];

  export interface DigitalTransferMovement {
    account: string;
    counts: DenominationCountTuple;
    digital: number;
    amount: number;
    [sourceMetadata: string]: unknown;
  }

  export type DigitalTransferTuple = [DigitalTransferMovement, DigitalTransferMovement];

  export type MovementMode = "digital" | "cash" | "mixed";

  export function inferMovementMode(entry: MovementLike | null | undefined): MovementMode {
    const counts = entry?.counts;
    const hasCash = Array.isArray(counts) && counts.some(value => numeric(value) !== 0);
    const hasDigital = numeric(entry?.digital) !== 0;
    return hasCash && hasDigital ? "mixed" : hasCash ? "cash" : "digital";
  }

  export function buildDigitalTransfer(
    source: unknown,
    destination: unknown,
    amount: unknown,
    denominations: readonly Denomination[]
  ): DigitalTransferTuple {
    const from = String(source ?? "").trim();
    const to = String(destination ?? "").trim();
    const value = typeof amount === "number" ? amount : Number(String(amount ?? "").trim());
    if (!from || !to) throw new Error("Choose both a source and destination partition.");
    if (from.toLocaleLowerCase() === to.toLocaleLowerCase()) throw new Error("Source and destination must be different partitions.");
    if (!Number.isFinite(value) || value <= 0) throw new Error("Enter a transfer amount greater than zero.");
    const counts = Array(denominations.length).fill(0) as DenominationCountTuple;
    return [
      { account: from, counts: [...counts] as DenominationCountTuple, digital: -value, amount: -value },
      { account: to, counts: [...counts] as DenominationCountTuple, digital: value, amount: value }
    ];
  }

}

declare const module: { exports: unknown } | undefined;
if (typeof module !== "undefined" && module.exports) {
  module.exports = WalletDomain;
}
