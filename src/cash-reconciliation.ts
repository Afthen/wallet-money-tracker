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
}

declare const module: { exports: unknown } | undefined;
if (typeof module !== "undefined" && module.exports) {
  module.exports = WalletDomain;
}
