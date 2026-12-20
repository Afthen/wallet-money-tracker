"use strict";
var WalletMovementForm;
(function (WalletMovementForm) {
    function hasMonetaryValues(movements) {
        return movements.some(movement => movement.digital !== 0 || movement.counts.some(count => count !== 0));
    }
    WalletMovementForm.hasMonetaryValues = hasMonetaryValues;
    function addMovementRow(rows, account, helpers) {
        const templateContainer = helpers.createTemplateContainer();
        templateContainer.innerHTML = helpers.renderTemplate(account);
        const card = templateContainer.firstElementChild;
        card.querySelector(".remove-movement").addEventListener("click", () => {
            if (rows.children.length > 1) {
                let hasValue = true;
                try {
                    hasValue = hasMonetaryValues([readMovement(card, helpers)]);
                }
                catch {
                    // Invalid input is treated conservatively as potentially valued.
                }
                if (hasValue && helpers.confirm && !helpers.confirm("Remove this partition movement and its entered value?"))
                    return;
                card.remove();
                helpers.updateTotals();
            }
        });
        card.querySelectorAll("input").forEach(input => input.addEventListener("input", () => helpers.updateTotals()));
        card.querySelectorAll("[data-denom-step]").forEach(button => button.addEventListener("click", () => {
            const input = button.closest(".denom-field").querySelector("[data-denom]");
            const step = Number(button.dataset.denomStep);
            input.value = String(helpers.numeric(input.value) + step);
            helpers.updateTotals();
        }));
        rows.appendChild(card);
        helpers.updateTotals();
        return card;
    }
    WalletMovementForm.addMovementRow = addMovementRow;
    function readNumericInput(input, label, kind) {
        const raw = input.value.trim();
        if (!raw)
            return 0;
        if (kind === "count") {
            const value = Number(raw);
            if (!Number.isFinite(value))
                throw new Error(label + " must be a valid number.");
            if (!Number.isSafeInteger(value))
                throw new Error(label + " must be a whole number.");
            return value;
        }
        const match = /^([+-]?)(\d+)(?:\.(\d{0,2}))?$/.exec(raw);
        if (!match)
            throw new Error("Digital amounts must use decimal notation with whole cents; exponent notation is not supported.");
        const whole = BigInt(match[2]);
        const fraction = BigInt((match[3] ?? "").padEnd(2, "0") || "0");
        const cents = whole * 100n + fraction;
        const signedCents = match[1] === "-" ? -cents : cents;
        if (signedCents > BigInt(Number.MAX_SAFE_INTEGER) || signedCents < BigInt(Number.MIN_SAFE_INTEGER)) {
            throw new Error("Digital amounts must stay within the safe integer-cent precision range.");
        }
        return Number(signedCents) / 100;
    }
    function updateMovementTotals(container, totalElement, helpers) {
        const movements = Array.from(container.querySelectorAll(".movement-card"));
        let total = 0;
        let invalid = false;
        movements.forEach(card => {
            const valueElement = card.querySelector(".movement-value");
            try {
                const entry = readMovement(card, helpers);
                total += entry.amount;
                card.dataset.invalid = "false";
                card.querySelectorAll("[data-denom], .digital-input").forEach(input => input.removeAttribute("aria-invalid"));
                valueElement.textContent = helpers.formatMoney(entry.amount);
            }
            catch {
                invalid = true;
                card.dataset.invalid = "true";
                card.querySelectorAll("[data-denom], .digital-input").forEach(input => input.setAttribute("aria-invalid", "true"));
                valueElement.textContent = "Invalid amount";
            }
        });
        totalElement.textContent = invalid ? "Check amounts" : helpers.formatMoney(total);
    }
    WalletMovementForm.updateMovementTotals = updateMovementTotals;
    function readMovement(card, helpers) {
        const counts = helpers.denominations.map(value => {
            const input = card.querySelector('[data-denom="' + value + '"]');
            return readNumericInput(input, "Cash denomination counts", "count");
        });
        const digital = readNumericInput(card.querySelector(".digital-input"), "Digital amount", "digital");
        const account = card.querySelector(".account-input").value.trim();
        return { account, counts, digital, amount: helpers.entryAmount({ counts, digital }) };
    }
    WalletMovementForm.readMovement = readMovement;
})(WalletMovementForm || (WalletMovementForm = {}));
globalThis.WalletMovementForm = WalletMovementForm;
