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
}

declare const module: { exports: unknown } | undefined;
if (typeof module !== "undefined" && module.exports) {
  module.exports = WalletDomain;
}
