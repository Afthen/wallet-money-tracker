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
    card.querySelectorAll<HTMLButtonElement>("[data-denom-step]").forEach(button =>
      button.addEventListener("click", () => {
        const input = button.closest<HTMLElement>(".denom-field")!.querySelector<HTMLInputElement>("[data-denom]")!;
        const step = Number(button.dataset.denomStep);
        input.value = String(helpers.numeric(input.value) + step);
        helpers.updateTotals();
      })
    );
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
    const counts = helpers.denominations.map(value =>
      helpers.numeric(card.querySelector<HTMLInputElement>('[data-denom="' + value + '"]')!.value)
    );
    const digital = helpers.numeric(card.querySelector<HTMLInputElement>(".digital-input")!.value);
    const account = card.querySelector<HTMLInputElement>(".account-input")!.value.trim();
    return { account, counts, digital, amount: helpers.entryAmount({ counts, digital }) };
  }
}

(globalThis as typeof globalThis & { WalletMovementForm: typeof WalletMovementForm }).WalletMovementForm = WalletMovementForm;
