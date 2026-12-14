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
  }

  function getElement<T extends HTMLElement>(id: string): T {
    const element = document.getElementById(id);
    if (!element) throw new Error("Missing reconciliation element: " + id);
    return element as T;
  }

  function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  export function refresh(dependencies: Dependencies): void {
    const account = getElement<HTMLSelectElement>("reconcileAccount").value;
    const inputs = [...getElement<HTMLDivElement>("reconcileDenominations").querySelectorAll<HTMLInputElement>("[data-count-denom]")];
    const values = inputs.map(input => input.value.trim());
    const digitalInput = getElement<HTMLInputElement>("reconcileDigitalCount");
    const result = getElement<HTMLDivElement>("reconcileResult");
    const detail = dependencies.getAccountComposition()[account];

    if (!account || !detail) {
      result.textContent = "Choose a partition.";
      return;
    }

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
        const value = Number(raw);
        const cents = value * 100;
        const countedCents = Math.round(cents);
        if (!Number.isFinite(value) || !Number.isSafeInteger(countedCents) || Math.abs(cents - countedCents) > 1e-7) {
          result.textContent = "Enter a valid digital amount using whole cents.";
          return;
        }
        const expectedCents = Math.round(detail.digital * 100);
        output.push(WalletView.renderDigitalReconciliationResult(expectedCents, countedCents, { formatMoney: dependencies.formatMoney }));
      }
      result.innerHTML = output.join("");
    } catch (error) {
      result.textContent = errorMessage(error);
    }
  }

  export function open(preselectedAccount: string, dependencies: Dependencies): void {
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
    getElement<HTMLDivElement>("reconcileResult").textContent = "Enter the counted balance to compare.";
    const selected = dependencies.getAccountComposition()[accountSelect.value];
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
