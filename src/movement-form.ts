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

  function readNumericInput(input: HTMLInputElement, label: string, kind: "count" | "digital"): number {
    const raw = input.value.trim();
    if (!raw) return 0;
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error(label + " must be a valid number.");
    if (kind === "count" && !Number.isSafeInteger(value)) {
      throw new Error(label + " must be a whole number.");
    }
    if (kind === "digital") {
      const cents = Math.round(value * 100);
      if (!Number.isSafeInteger(cents) || Math.abs(value * 100 - cents) > 1e-7) {
        throw new Error("Digital amounts must use whole cents and stay within the safe precision range.");
      }
    }
    return value;
  }

  export function updateMovementTotals(
    container: HTMLElement,
    totalElement: HTMLElement,
    helpers: MovementFormHelpers
  ): void {
    const movements = Array.from(container.querySelectorAll<HTMLElement>(".movement-card"));
    let total = 0;
    let invalid = false;
    movements.forEach(card => {
      const valueElement = card.querySelector<HTMLElement>(".movement-value")!;
      try {
        const entry = readMovement(card, helpers);
        total += entry.amount;
        card.dataset.invalid = "false";
        card.querySelectorAll<HTMLInputElement>("[data-denom], .digital-input").forEach(input => input.removeAttribute("aria-invalid"));
        valueElement.textContent = helpers.formatMoney(entry.amount);
      } catch {
        invalid = true;
        card.dataset.invalid = "true";
        card.querySelectorAll<HTMLInputElement>("[data-denom], .digital-input").forEach(input => input.setAttribute("aria-invalid", "true"));
        valueElement.textContent = "Invalid amount";
      }
    });
    totalElement.textContent = invalid ? "Check amounts" : helpers.formatMoney(total);
  }

  export function readMovement(card: HTMLElement, helpers: MovementFormHelpers): MovementFormValue {
    const counts = helpers.denominations.map(value => {
      const input = card.querySelector<HTMLInputElement>('[data-denom="' + value + '"]')!;
      return readNumericInput(input, "Cash denomination counts", "count");
    });
    const digital = readNumericInput(card.querySelector<HTMLInputElement>(".digital-input")!, "Digital amount", "digital");
    const account = card.querySelector<HTMLInputElement>(".account-input")!.value.trim();
    return { account, counts, digital, amount: helpers.entryAmount({ counts, digital }) };
  }
}

(globalThis as typeof globalThis & { WalletMovementForm: typeof WalletMovementForm }).WalletMovementForm = WalletMovementForm;
