namespace WalletMovementForm {
  export interface MovementFormValue {
    account: string;
    counts: number[];
    digital: number;
    amount: number;
  }

  export function hasMonetaryValues(movements: readonly MovementFormValue[]): boolean {
    return movements.some(movement =>
      movement.digital !== 0 || movement.counts.some(count => count !== 0)
    );
  }

  export interface MovementFormHelpers {
    denominations: readonly number[];
    numeric(value: unknown): number;
    entryAmount(entry: { counts: number[]; digital: number }): number;
    formatMoney(value: number): string;
  }


  export interface MovementRowHelpers extends MovementFormHelpers {
    createTemplateContainer(): HTMLDivElement;
    renderTemplate(account: string): string;
    updateTotals(): void;
  }

  export function setMovementMode(card: HTMLElement, mode: string): void {
    card.querySelector<HTMLSelectElement>(".movement-mode")!.value = mode;
    card.querySelector<HTMLElement>(".digital-field")!.hidden = mode === "cash";
    const denominations = card.querySelector<HTMLDetailsElement>(".denom-details")!;
    denominations.hidden = mode === "digital";
    denominations.open = mode !== "digital";
  }



  export function addMovementRow(rows: HTMLElement, account: string, helpers: MovementRowHelpers): HTMLElement {
    const templateContainer = helpers.createTemplateContainer();
    templateContainer.innerHTML = helpers.renderTemplate(account);
    const card = templateContainer.firstElementChild as HTMLElement;
    card.querySelector<HTMLButtonElement>(".remove-movement")!.addEventListener("click", () => {
      if (rows.children.length > 1) {
        card.remove();
        helpers.updateTotals();
      }
    });
    card.querySelectorAll<HTMLInputElement>("input").forEach(input =>
      input.addEventListener("input", () => helpers.updateTotals())
    );
    card.querySelector<HTMLSelectElement>(".movement-mode")!.addEventListener("change", event => {
      setMovementMode(card, (event.target as HTMLSelectElement).value);
      helpers.updateTotals();
    });
    setMovementMode(card, "digital");
    rows.appendChild(card);
    helpers.updateTotals();
    return card;
  }

  export function updateMovementTotals(
    container: HTMLElement,
    totalElement: HTMLElement,
    helpers: MovementFormHelpers
  ): void {
    const movements = Array.from(container.querySelectorAll<HTMLElement>(".movement-card"));
    let total = 0;
    movements.forEach(card => {
      const entry = readMovement(card, helpers);
      total += entry.amount;
      card.querySelector<HTMLElement>(".movement-value")!.textContent = helpers.formatMoney(entry.amount);
    });
    totalElement.textContent = helpers.formatMoney(total);
  }

  export function readMovement(card: HTMLElement, helpers: MovementFormHelpers): MovementFormValue {
    const mode = card.querySelector<HTMLSelectElement>(".movement-mode")!.value;
    const counts = mode === "digital"
      ? Array(helpers.denominations.length).fill(0) as number[]
      : helpers.denominations.map(value => helpers.numeric(card.querySelector<HTMLInputElement>('[data-denom="' + value + '"]')!.value));
    const digital = mode === "cash" ? 0 : helpers.numeric(card.querySelector<HTMLInputElement>(".digital-input")!.value);
    const account = card.querySelector<HTMLInputElement>(".account-input")!.value.trim();
    return { account, counts, digital, amount: helpers.entryAmount({ counts, digital }) };
  }
}

(globalThis as typeof globalThis & { WalletMovementForm: typeof WalletMovementForm }).WalletMovementForm = WalletMovementForm;
