declare namespace WalletDomain {
  function canonicalPartitionKey(value: unknown): string;
  function validatePartitionName(value: unknown): { account: string; displayName: string };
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
    accounts: readonly { account: string; displayName: string }[],
    denominations: readonly import("./domain").Denomination[],
    escapeHTML: (value: unknown) => string
  ): { accountsHTML: string; denominationsHTML: string };
}
