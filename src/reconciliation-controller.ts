declare namespace WalletView {
  function renderReconciliationControls(
    accounts: readonly { account: string; displayName: string }[],
    denominations: readonly number[],
    escapeHTML: (value: unknown) => string
  ): { accountsHTML: string; denominationsHTML: string };
}

namespace WalletReconciliationController {
  type Denomination = 1000 | 500 | 200 | 100 | 50 | 20 | 10 | 5 | 1;

  interface AccountComposition {
    displayName: string;
    counts: number[];
    digital: number;
    type: "physical" | "digital" | "mixed";
    isRetired?: boolean;
  }

  export interface Dependencies {
    denominations: readonly Denomination[];
    getAccountComposition(): Readonly<Record<string, AccountComposition>>;
    escapeHTML(value: unknown): string;
    formatMoney(value: number): string;
    toast(message: string): void;
    hasCorrection(account: string): boolean;
    addCorrection(
      movement: import("../types/domain").Movement | null,
      account: string,
      description: string
    ): void;
  }

  interface PendingCorrection {
    account: string;
    result: CorrectionMovementResult;
  }

  let pendingCorrection: PendingCorrection | null = null;

  function getElement<T extends HTMLElement>(id: string): T {
    const element = document.getElementById(id);
    if (!element) throw new Error("Missing reconciliation element: " + id);
    return element as T;
  }

  function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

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

  export function refresh(dependencies: Dependencies): void {
    pendingCorrection = null;
    const account = getElement<HTMLSelectElement>("reconcileAccount").value;
    const detail = dependencies.getAccountComposition()[account];
    const result = getElement<HTMLDivElement>("reconcileResult");
    if (!account || !detail) {
      result.textContent = "Choose a partition.";
      result.hidden = false;
      return;
    }

    try {
      const rawCounts = [...getElement<HTMLDivElement>("reconcileDenominations")
        .querySelectorAll<HTMLInputElement>("[data-count-denom]")].map(input => input.value.trim());
      const expectedCounts = detail.type === "digital" ? Array(9).fill(0) : detail.counts.slice();
      let countedCounts: number[];
      if (detail.type === "digital") {
        countedCounts = Array(9).fill(0);
      } else {
        if (rawCounts.length !== 9 || rawCounts.some(value => value === "")) {
          result.textContent = "Enter all nine denomination counts.";
          result.hidden = false;
          return;
        }
        countedCounts = rawCounts.map(value => {
          const count = Number(value);
          if (!Number.isSafeInteger(count) || count < 0) {
            throw new Error("Cash counts must be non-negative whole numbers.");
          }
          return count;
        });
      }

      const expectedDigitalCents = detail.type === "physical" ? 0 : Math.round(detail.digital * 100);
      if (!Number.isSafeInteger(expectedDigitalCents) || expectedDigitalCents < 0) {
        throw new Error("The recorded digital balance is invalid.");
      }
      const countedDigitalCents = detail.type === "physical"
        ? 0
        : parseDigitalCents(getElement<HTMLInputElement>("reconcileDigitalCount").value.trim());
      const correction = buildCorrectionMovement({
        account,
        displayName: detail.displayName,
        expectedCounts,
        countedCounts,
        expectedDigitalCents,
        countedDigitalCents,
        denominations: dependencies.denominations
      });
      pendingCorrection = { account, result: correction };

      const hasCorrection = dependencies.hasCorrection(account);
      const action = correction.movement
        ? hasCorrection ? "update" : "add"
        : hasCorrection ? "remove" : "";
      const actionLabel = action === "update"
        ? "Update correction"
        : action === "remove"
          ? "Remove correction"
          : "Add correction to transaction";
      const delta = correction.deltaTotalCents;
      const deltaLabel = (delta > 0 ? "+" : "") + dependencies.formatMoney(delta / 100);
      const varianceClass = delta === 0 ? "balanced" : "unbalanced";
      const balanceNote = correction.movement && delta === 0
        ? "Total value is unchanged, but the cash denomination composition differs."
        : correction.movement
          ? "This adjustment will be added to the transaction above. It is saved only when you save the transaction."
          : "The counted balance matches the recorded balance.";
      result.innerHTML =
        '<div class="reconcile-totals">' +
          '<div><span>Recorded</span><b>' + dependencies.formatMoney(correction.beforeTotalCents / 100) + '</b></div>' +
          '<div><span>Counted</span><b>' + dependencies.formatMoney(correction.afterTotalCents / 100) + '</b></div>' +
        '</div>' +
        '<strong class="reconcile-variance ' + varianceClass + '">Adjustment ' + deltaLabel + '</strong>' +
        '<p class="reconcile-match-note">' + dependencies.escapeHTML(balanceNote) + '</p>' +
        (action
          ? '<button type="button" class="secondary-button reconcile-add-button" data-reconciliation-action="' + action + '">' + actionLabel + '</button>'
          : '<p class="reconcile-match-note">No adjustment needed.</p>');
      result.hidden = false;
    } catch (error) {
      pendingCorrection = null;
      result.textContent = errorMessage(error);
      result.hidden = false;
    }
  }

  export function handleAction(event: Event, dependencies: Dependencies): void {
    const target = event.target as HTMLElement | null;
    const button = target?.closest<HTMLButtonElement>("[data-reconciliation-action]");
    if (!button || !pendingCorrection) return;
    const action = button.dataset.reconciliationAction;
    if (action !== "add" && action !== "update" && action !== "remove") return;
    try {
      const movement = action === "remove" ? null : pendingCorrection.result.movement;
      dependencies.addCorrection(movement, pendingCorrection.account, pendingCorrection.result.description);
      dependencies.toast(action === "remove"
        ? "Correction removed from transaction"
        : action === "update"
          ? "Correction updated in transaction"
          : "Correction added to transaction");
      refresh(dependencies);
      const result = getElement<HTMLDivElement>("reconcileResult");
      const note = action === "remove"
        ? "The correction was removed from the transaction draft."
        : "The correction is in the transaction draft. Save the transaction to record it.";
      result.insertAdjacentHTML("beforeend", '<p class="reconcile-match-note">' + dependencies.escapeHTML(note) + '</p>');
    } catch (error) {
      const result = getElement<HTMLDivElement>("reconcileResult");
      result.textContent = errorMessage(error);
      result.hidden = false;
    }
  }

  export function open(preselectedAccount: string, dependencies: Dependencies): void {
    pendingCorrection = null;
    const accounts = Object.entries(dependencies.getAccountComposition())
      .filter(([, detail]) => !detail.isRetired)
      .sort(([, a], [, b]) => a.displayName.localeCompare(b.displayName))
      .map(([account, detail]) => ({ account, displayName: detail.displayName }));
    const accountKeys = accounts.map(item => item.account);
    const controls = WalletView.renderReconciliationControls(accounts, dependencies.denominations, dependencies.escapeHTML);
    const accountSelect = getElement<HTMLSelectElement>("reconcileAccount");
    accountSelect.innerHTML = controls.accountsHTML;
    if (accountKeys.includes(preselectedAccount)) accountSelect.value = preselectedAccount;
    else if (accountKeys[0] !== undefined) accountSelect.value = accountKeys[0];
    getElement<HTMLDivElement>("reconcileDenominations").innerHTML = controls.denominationsHTML;
    getElement<HTMLInputElement>("reconcileDigitalCount").value = "";
    getElement<HTMLDivElement>("reconcileResult").textContent = "";
    getElement<HTMLDivElement>("reconcileResult").hidden = true;
    getElement<HTMLElement>("reconciliationPanel").hidden = false;

    if (!accountKeys.length) {
      getElement<HTMLElement>("reconciliationPanel").hidden = true;
      dependencies.toast("Create a partition before reconciling balances");
      return;
    }

    const selected = dependencies.getAccountComposition()[accountSelect.value];
    getElement<HTMLElement>("reconcileCashSection").hidden = selected?.type === "digital";
    getElement<HTMLElement>("reconcileDigitalSection").hidden = selected?.type === "physical";
    const focusTarget = selected?.type === "digital"
      ? getElement<HTMLInputElement>("reconcileDigitalCount")
      : getElement<HTMLDivElement>("reconcileDenominations").querySelector<HTMLInputElement>("input");
    focusTarget?.focus();
    refresh(dependencies);
  }

  export function close(): void {
    pendingCorrection = null;
    getElement<HTMLElement>("reconciliationPanel").hidden = true;
  }
}

(globalThis as typeof globalThis & { WalletReconciliationController: typeof WalletReconciliationController }).WalletReconciliationController = WalletReconciliationController;
