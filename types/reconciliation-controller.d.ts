declare namespace WalletStorage {
  interface ReconciliationSnapshot {
    account: string;
    displayName: string;
    partitionType: "physical" | "digital" | "mixed";
    counts: readonly number[];
    digitalCents: number;
  }
  interface ApplyReconciliationInput {
    operationId: string;
    expected: ReconciliationSnapshot;
    countedCounts: readonly number[];
    countedDigitalCents: number;
    date: string;
    createdAt: string;
  }
  interface ApplyReconciliationResult {
    status: "applied" | "already_applied";
    transactionId: string;
  }
  function applyReconciliation(input: ApplyReconciliationInput): Promise<ApplyReconciliationResult>;
}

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

declare namespace WalletReconciliationController {
  interface CorrectionMovementInput {
    account: string;
    displayName: string;
    expectedCounts: readonly number[];
    countedCounts: readonly number[];
    expectedDigitalCents: number;
    countedDigitalCents: number;
    denominations: readonly import("./domain").Denomination[];
  }
  interface CorrectionMovementResult {
    description: string;
    movement: import("./domain").Movement | null;
    beforeTotalCents: number;
    afterTotalCents: number;
    deltaTotalCents: number;
  }
  function buildCorrectionMovement(input: CorrectionMovementInput): CorrectionMovementResult;
}
