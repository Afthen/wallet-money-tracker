namespace WalletReconciliationController {
  type Denomination = 1000 | 500 | 200 | 100 | 50 | 20 | 10 | 5 | 1;

  export function parseDigitalCents(raw: string): number {
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) {
      throw new Error("Enter a valid digital amount using whole cents.");
    }
    const [whole = "", fraction = ""] = raw.split(".");
    const cents = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
    if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("Enter a valid digital amount using whole cents.");
    }
    return Number(cents);
  }

  export interface CorrectionMovementInput {
    account: string;
    displayName: string;
    expectedCounts: readonly number[];
    countedCounts: readonly number[];
    expectedDigitalCents: number;
    countedDigitalCents: number;
    denominations: readonly Denomination[];
  }

  export interface CorrectionMovementResult {
    description: string;
    movement: import("../types/domain").Movement | null;
    beforeTotalCents: number;
    afterTotalCents: number;
    deltaTotalCents: number;
  }

  export function buildCorrectionMovement(input: CorrectionMovementInput): CorrectionMovementResult {
    if (!input.account.trim() || !input.displayName.trim()) {
      throw new Error("A reconciliation correction needs a partition identity and display name.");
    }
    if (input.expectedCounts.length !== input.denominations.length ||
        input.countedCounts.length !== input.denominations.length ||
        input.denominations.length !== 9) {
      throw new Error("Reconciliation must contain all nine denomination counts.");
    }
    if (!Number.isSafeInteger(input.expectedDigitalCents) || input.expectedDigitalCents < 0 ||
        !Number.isSafeInteger(input.countedDigitalCents) || input.countedDigitalCents < 0) {
      throw new Error("Digital reconciliation values must be non-negative whole cents.");
    }

    let expectedCashCents = 0n;
    let countedCashCents = 0n;
    const differences: number[] = [];
    for (let index = 0; index < input.denominations.length; index += 1) {
      const denomination = input.denominations[index];
      const expected = input.expectedCounts[index];
      const counted = input.countedCounts[index];
      if (denomination === undefined || expected === undefined || counted === undefined ||
          !Number.isSafeInteger(denomination) || denomination <= 0 ||
          !Number.isSafeInteger(expected) || expected < 0 ||
          !Number.isSafeInteger(counted) || counted < 0) {
        throw new Error("Cash reconciliation counts must be non-negative whole numbers.");
      }
      const difference = counted - expected;
      if (!Number.isSafeInteger(difference)) {
        throw new Error("The reconciliation correction exceeds the safe integer range.");
      }
      differences.push(difference);
      expectedCashCents += BigInt(expected) * BigInt(denomination) * 100n;
      countedCashCents += BigInt(counted) * BigInt(denomination) * 100n;
    }

    const before = expectedCashCents + BigInt(input.expectedDigitalCents);
    const after = countedCashCents + BigInt(input.countedDigitalCents);
    const delta = after - before;
    const maximum = BigInt(Number.MAX_SAFE_INTEGER);
    if (before > maximum || after > maximum || delta > maximum || delta < -maximum) {
      throw new Error("The reconciliation total exceeds the safe integer range.");
    }

    const digitalDeltaCents = input.countedDigitalCents - input.expectedDigitalCents;
    if (!Number.isSafeInteger(digitalDeltaCents)) {
      throw new Error("The reconciliation correction exceeds the safe integer range.");
    }
    const hasDifference = digitalDeltaCents !== 0 || differences.some(value => value !== 0);
    const movement = hasDifference
      ? {
          account: input.account,
          displayName: input.displayName,
          counts: differences as import("../types/domain").DenominationCounts,
          digital: digitalDeltaCents / 100,
          amount: Number(delta) / 100
        }
      : null;

    return {
      description: "Balance reconciliation",
      movement,
      beforeTotalCents: Number(before),
      afterTotalCents: Number(after),
      deltaTotalCents: Number(delta)
    };
  }
}

(globalThis as typeof globalThis & { WalletReconciliationController: typeof WalletReconciliationController }).WalletReconciliationController = WalletReconciliationController;
