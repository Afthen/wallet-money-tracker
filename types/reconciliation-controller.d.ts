declare namespace WalletDomain {
  function canonicalPartitionKey(value: unknown): string;
  function validatePartitionName(value: unknown): { account: string; displayName: string };

  interface ReconciliationSnapshot {
    account: string;
    displayName: string;
    partitionType: "physical" | "digital" | "mixed";
    counts: readonly number[];
    digitalCents: number;
  }
  interface ReconciliationAdjustment {
    account: string;
    displayName: string;
    partitionType: "physical" | "digital" | "mixed";
    beforeCounts: number[];
    afterCounts: number[];
    countDeltas: number[];
    beforeDigitalCents: number;
    afterDigitalCents: number;
    digitalDeltaCents: number;
    beforeTotalCents: number;
    afterTotalCents: number;
    varianceTotalCents: number;
  }
  function prepareReconciliationAdjustment(
    snapshot: ReconciliationSnapshot,
    countedCounts: unknown,
    countedDigitalCents: unknown,
    denominations: readonly import("./domain").Denomination[]
  ): ReconciliationAdjustment;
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
