declare namespace WalletDomain {
  interface CashReconciliation {
    expectedTotal: number;
    countedTotal: number;
    variance: number;
    differences: number[];
    denominationDetails: Array<{
      denomination: number;
      expected: number;
      counted: number;
      difference: number;
    }>;
  }
  function calculateCashReconciliation(
    expectedCounts: unknown,
    countedCounts: unknown,
    denominations: readonly (1000 | 500 | 200 | 100 | 50 | 20 | 10 | 5 | 1)[]
  ): CashReconciliation;
}

declare namespace WalletView {
  function renderReconciliationResult(
    comparison: WalletDomain.CashReconciliation,
    helpers: { formatMoney(value: number): string }
  ): string;
  function renderReconciliationControls(
    names: readonly string[],
    denominations: readonly (1000 | 500 | 200 | 100 | 50 | 20 | 10 | 5 | 1)[],
    escapeHTML: (value: unknown) => string
  ): { accountsHTML: string; denominationsHTML: string };
}
