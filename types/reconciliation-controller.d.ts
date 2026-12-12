declare namespace WalletDomain {
  function calculateCashReconciliation(
    expectedCounts: unknown,
    countedCounts: unknown,
    denominations: readonly import("./domain").Denomination[]
  ): import("./domain").CashReconciliation;
}

declare namespace WalletView {
  function renderReconciliationResult(
    comparison: import("./domain").CashReconciliation,
    helpers: { formatMoney(value: number): string }
  ): string;
  function renderReconciliationControls(
    names: readonly string[],
    denominations: readonly import("./domain").Denomination[],
    escapeHTML: (value: unknown) => string
  ): { accountsHTML: string; denominationsHTML: string };
}
