declare namespace WalletView {
  function renderDigitalReconciliationResult(
    expectedCents: number,
    countedCents: number,
    helpers: { formatMoney(value: number): string }
  ): string;
}

namespace WalletReconciliationController {
  type Denomination = 1000 | 500 | 200 | 100 | 50 | 20 | 10 | 5 | 1;

  interface AccountComposition {
    displayName: string;
    counts: number[];
    digital: number;
    type: "physical" | "digital" | "mixed";
  }

  export interface Dependencies {
    denominations: readonly Denomination[];
    getAccountComposition(): Readonly<Record<string, AccountComposition>>;
    escapeHTML(value: unknown): string;
    formatMoney(value: number): string;
    toast(message: string): void;
    applyReconciliation(input: WalletStorage.ApplyReconciliationInput): Promise<WalletStorage.ApplyReconciliationResult>;
    refreshState(): Promise<void>;
  }

  interface PendingReview {
    input: WalletStorage.ApplyReconciliationInput;
    displayName: string;
    beforeTotalCents: number;
    afterTotalCents: number;
  }

  let pendingReview: PendingReview | null = null;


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
      description: "Balance reconciliation: " + input.displayName,
      movement,
      beforeTotalCents: Number(before),
      afterTotalCents: Number(after),
      deltaTotalCents: Number(delta)
    };
  }

  function prepareReconciliationGrid(type: AccountComposition["type"] | undefined): void {
    const form = getElement<HTMLFormElement>("reconcileForm");
    const cashSection = getElement<HTMLElement>("reconcileCashSection");
    const denominations = getElement<HTMLDivElement>("reconcileDenominations");
    const digitalSection = getElement<HTMLElement>("reconcileDigitalSection");
    const result = getElement<HTMLDivElement>("reconcileResult");

    form.style.display = "grid";
    form.style.gridTemplateColumns = "repeat(3, minmax(0, 1fr))";
    form.style.columnGap = "9px";
    form.style.rowGap = "9px";
    [
      form.querySelector<HTMLElement>("h2"),
      form.querySelector<HTMLElement>(".form-note"),
      form.querySelector<HTMLElement>("label.field-label"),
      result,
      form.querySelector<HTMLElement>(".dialog-actions")
    ].forEach(element => {
      if (element) element.style.gridColumn = "1 / -1";
    });

    // Flatten the existing cash section and denomination grid into the dialog's
    // shared grid so the nine physical rows and Digital row are true peers.
    cashSection.style.display = type === "digital" ? "none" : "contents";
    denominations.style.display = "contents";
    const cashHeading = cashSection.querySelector<HTMLElement>("h3");
    if (cashHeading) cashHeading.hidden = true;
    const digitalHeading = digitalSection.querySelector<HTMLElement>("h3");
    if (digitalHeading) digitalHeading.hidden = true;
    digitalSection.style.gridColumn = "1 / -1";
    digitalSection.style.marginTop = "0";
    getElement<HTMLInputElement>("reconcileDigitalCount").setAttribute("aria-label", "Digital amount counted in PHP pesos");
  }

  export function refresh(dependencies: Dependencies): void {
    pendingReview = null;
    const account = getElement<HTMLSelectElement>("reconcileAccount").value;
    const inputs = [...getElement<HTMLDivElement>("reconcileDenominations").querySelectorAll<HTMLInputElement>("[data-count-denom]")];
    const values = inputs.map(input => input.value.trim());
    const digitalInput = getElement<HTMLInputElement>("reconcileDigitalCount");
    const result = getElement<HTMLDivElement>("reconcileResult");
    const detail = dependencies.getAccountComposition()[account];

    if (!account || !detail) {
      result.textContent = "Choose a partition.";
      result.hidden = false;
      return;
    }

    prepareReconciliationGrid(detail.type);
    result.hidden = false;
    try {
      const output: string[] = [];
      if (detail.type !== "digital") {
        if (values.some(value => value === "")) {
          result.textContent = "Enter all nine denomination counts to compare.";
          return;
        }
        const comparison = WalletDomain.calculateCashReconciliation(detail.counts, values, dependencies.denominations);
        output.push(WalletView.renderReconciliationResult(comparison, { formatMoney: dependencies.formatMoney }));
      }
      if (detail.type !== "physical") {
        const raw = digitalInput.value.trim();
        if (!raw) {
          result.textContent = "Enter the digital balance counted to compare.";
          return;
        }
        const countedCents = parseDigitalCents(raw);
        const expectedCents = Math.round(detail.digital * 100);
        if (!Number.isSafeInteger(expectedCents) || expectedCents < 0) {
          result.textContent = "The recorded digital balance is invalid.";
          return;
        }
        output.push(WalletView.renderDigitalReconciliationResult(expectedCents, countedCents, { formatMoney: dependencies.formatMoney }));
      }
      // The preview remains read-only until the user explicitly reviews and confirms.
      result.innerHTML = output.join("") + '<div class="dialog-actions"><button type="button" class="secondary-button" data-reconciliation-action="review">Review adjustment</button></div>';
    } catch (error) {
      result.textContent = errorMessage(error);
    }
  }

  export async function handleAction(event: Event, dependencies: Dependencies): Promise<void> {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const button = target.closest<HTMLButtonElement>("[data-reconciliation-action]");
    if (!button) return;
    const action = button.dataset.reconciliationAction;
    const result = getElement<HTMLDivElement>("reconcileResult");

    if (action === "cancel") {
      pendingReview = null;
      refresh(dependencies);
      return;
    }

    if (action === "review") {
      try {
        const account = getElement<HTMLSelectElement>("reconcileAccount").value;
        const detail = dependencies.getAccountComposition()[account];
        if (!account || !detail) throw new Error("Choose a partition.");
        const inputs = [...getElement<HTMLDivElement>("reconcileDenominations").querySelectorAll<HTMLInputElement>("[data-count-denom]")];
        const rawCounts = inputs.map(input => input.value.trim());
        const expectedCounts = detail.type === "digital" ? Array(9).fill(0) : detail.counts.slice();
        const countedCounts = detail.type === "digital" ? Array(9).fill(0) : rawCounts.map(Number);
        if (detail.type !== "digital") {
          if (rawCounts.length !== 9 || rawCounts.some(value => value === "")) throw new Error("Enter all nine denomination counts to compare.");
          WalletDomain.calculateCashReconciliation(detail.counts, rawCounts, dependencies.denominations);
          if (countedCounts.some(value => !Number.isSafeInteger(value) || value < 0)) throw new Error("Counted cash must use non-negative whole numbers.");
        }
        const expectedDigitalCents = detail.type === "physical" ? 0 : Math.round(detail.digital * 100);
        if (!Number.isSafeInteger(expectedDigitalCents) || expectedDigitalCents < 0) throw new Error("The recorded digital balance is invalid.");
        const countedDigitalCents = detail.type === "physical" ? 0 : parseDigitalCents(getElement<HTMLInputElement>("reconcileDigitalCount").value.trim());
        const operationId = globalThis.crypto?.randomUUID?.() || "reconciliation-" + Date.now() + "-" + Math.random().toString(36).slice(2);
        const now = new Date();
        const createdAt = now.toISOString();
        const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
        const totalCents = (counts: readonly number[], digitalCents: number) => {
          const cashCents = counts.reduce((sum, count, index) => sum + count * dependencies.denominations[index]! * 100, 0);
          const total = cashCents + digitalCents;
          if (!Number.isSafeInteger(cashCents) || !Number.isSafeInteger(total)) throw new Error("The reconciliation total exceeds the safe integer range.");
          return total;
        };
        pendingReview = {
          input: {
            operationId,
            expected: {
              account,
              displayName: detail.displayName,
              partitionType: detail.type,
              counts: expectedCounts,
              digitalCents: expectedDigitalCents
            },
            countedCounts,
            countedDigitalCents,
            date,
            createdAt
          },
          displayName: detail.displayName,
          beforeTotalCents: totalCents(expectedCounts, expectedDigitalCents),
          afterTotalCents: totalCents(countedCounts, countedDigitalCents)
        };
        result.innerHTML =
          '<p>Confirm the counted balance for <strong>' + dependencies.escapeHTML(detail.displayName) + '</strong>?</p>' +
          '<p>Recorded: ' + dependencies.formatMoney(pendingReview.beforeTotalCents / 100) +
          ' · Counted: ' + dependencies.formatMoney(pendingReview.afterTotalCents / 100) + '</p>' +
          '<div class="dialog-actions"><button type="button" class="secondary-button" data-reconciliation-action="cancel">Cancel</button>' +
          '<button type="button" class="primary-button" data-reconciliation-action="confirm">Confirm reconciliation</button></div>';
      } catch (error) {
        result.textContent = errorMessage(error);
      }
      return;
    }

    if (action === "confirm" && pendingReview) {
      button.disabled = true;
      try {
        const applied = await dependencies.applyReconciliation(pendingReview.input);
        await dependencies.refreshState();
        pendingReview = null;
        getElement<HTMLDialogElement>("reconcileDialog").close();
        dependencies.toast(applied.status === "already_applied" ? "This reconciliation was already applied." : "Balances reconciled.");
      } catch (error) {
        result.innerHTML =
          '<p>' + dependencies.escapeHTML(errorMessage(error)) + '</p>' +
          '<div class="dialog-actions"><button type="button" class="secondary-button" data-reconciliation-action="cancel">Return to count</button>' +
          '<button type="button" class="primary-button" data-reconciliation-action="confirm">Retry confirmation</button></div>';
      }
    }
  }

  export function open(preselectedAccount: string, dependencies: Dependencies): void {
    pendingReview = null;
    const accounts = Object.entries(dependencies.getAccountComposition())
      .sort(([, a], [, b]) => a.displayName.localeCompare(b.displayName))
      .map(([account, detail]) => ({ account, displayName: detail.displayName }));
    const accountKeys = accounts.map(item => item.account);
    const controls = WalletView.renderReconciliationControls(accounts, dependencies.denominations, dependencies.escapeHTML);
    const accountSelect = getElement<HTMLSelectElement>("reconcileAccount");
    accountSelect.innerHTML = controls.accountsHTML;
    if (accountKeys.includes(preselectedAccount)) accountSelect.value = preselectedAccount;
    else {
      const firstAccount = accountKeys[0];
      if (firstAccount !== undefined) accountSelect.value = firstAccount;
    }
    getElement<HTMLDivElement>("reconcileDenominations").innerHTML = controls.denominationsHTML;
    getElement<HTMLInputElement>("reconcileDigitalCount").value = "";
    getElement<HTMLDivElement>("reconcileResult").textContent = "";
    getElement<HTMLDivElement>("reconcileResult").hidden = true;
    const selected = dependencies.getAccountComposition()[accountSelect.value];
    prepareReconciliationGrid(selected?.type);
    getElement<HTMLDivElement>("reconcileCashSection").hidden = selected?.type === "digital";
    getElement<HTMLDivElement>("reconcileDigitalSection").hidden = selected?.type === "physical";

    if (!accountKeys.length) {
      dependencies.toast("Create a partition before reconciling balances");
      return;
    }

    getElement<HTMLDialogElement>("reconcileDialog").showModal();
    (selected?.type === "digital"
      ? getElement<HTMLInputElement>("reconcileDigitalCount")
      : getElement<HTMLDivElement>("reconcileDenominations").querySelector<HTMLInputElement>("input"))?.focus();
  }
}
