namespace WalletReconciliationController {
  type Denomination = 1000 | 500 | 200 | 100 | 50 | 20 | 10 | 5 | 1;

  interface AccountComposition {
    displayName: string;
    counts: number[];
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
    if (!element) throw new Error("Missing cash-reconciliation element: " + id);
    return element as T;
  }

  function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  export function refresh(dependencies: Dependencies): void {
    const account = getElement<HTMLSelectElement>("reconcileAccount").value;
    const inputs = [...getElement<HTMLDivElement>("reconcileDenominations").querySelectorAll<HTMLInputElement>("[data-count-denom]")];
    const values = inputs.map(input => input.value.trim());
    const result = getElement<HTMLDivElement>("reconcileResult");

    if (!account) {
      result.textContent = "Choose a partition.";
      return;
    }
    if (values.some(value => value === "")) {
      result.textContent = "Enter all nine denomination counts to compare.";
      return;
    }

    try {
      const expected = dependencies.getAccountComposition()[account]?.counts ??
        Array(dependencies.denominations.length).fill(0);
      const comparison = WalletDomain.calculateCashReconciliation(expected, values, dependencies.denominations);
      result.innerHTML = WalletView.renderReconciliationResult(comparison, { formatMoney: dependencies.formatMoney });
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
    getElement<HTMLDivElement>("reconcileDenominations").innerHTML = controls.denominationsHTML;
    getElement<HTMLDivElement>("reconcileResult").textContent = "Enter all nine denomination counts to compare.";

    if (!accountKeys.length) {
      dependencies.toast("Add a partition before reconciling cash");
      return;
    }

    getElement<HTMLDialogElement>("reconcileDialog").showModal();
    getElement<HTMLDivElement>("reconcileDenominations").querySelector<HTMLInputElement>("input")?.focus();
  }
}
