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

  export function parseDigitalCents(raw: string): number {
    if (!/^\\d+(?:\\.\\d{1,2})?$/.test(raw)) {
      throw new Error("Enter a valid digital amount using whole cents.");
    }
    const [whole = "", fraction = ""] = raw.split(".");
    const cents = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
    if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("Enter a valid digital amount using whole cents.");
    }
    return Number(cents);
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
