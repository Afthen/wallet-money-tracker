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
    confirm?(message: string): boolean;
  }

  export function addMovementRow(rows: HTMLElement, account: string, helpers: MovementRowHelpers): HTMLElement {
    const templateContainer = helpers.createTemplateContainer();
    templateContainer.innerHTML = helpers.renderTemplate(account);
    const card = templateContainer.firstElementChild as HTMLElement;
    card.querySelector<HTMLButtonElement>(".remove-movement")!.addEventListener("click", () => {
      if (rows.children.length > 1) {
        let hasValue = true;
        try {
          hasValue = hasMonetaryValues([readMovement(card, helpers)]);
        } catch {
          // Invalid input is treated conservatively as potentially valued.
        }
        if (hasValue && helpers.confirm && !helpers.confirm("Remove this partition movement and its entered value?")) return;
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
    if (kind === "count") {
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new Error(label + " must be a valid number.");
      if (!Number.isSafeInteger(value)) throw new Error(label + " must be a whole number.");
      return value;
    }
    const match = /^([+-]?)(\d+)(?:\.(\d{0,2}))?$/.exec(raw);
    if (!match) throw new Error("Digital amounts must use decimal notation with whole cents; exponent notation is not supported.");
    const whole = BigInt(match[2]!);
    const fraction = BigInt((match[3] ?? "").padEnd(2, "0") || "0");
    const cents = whole * 100n + fraction;
    const signedCents = match[1] === "-" ? -cents : cents;
    if (signedCents > BigInt(Number.MAX_SAFE_INTEGER) || signedCents < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new Error("Digital amounts must stay within the safe integer-cent precision range.");
    }
    return Number(signedCents) / 100;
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
