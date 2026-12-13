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
    function updateMovementTotals(container, totalElement, helpers) {
        const movements = Array.from(container.querySelectorAll(".movement-card"));
        let total = 0;
        movements.forEach(card => {
            const entry = readMovement(card, helpers);
            total += entry.amount;
            card.querySelector(".movement-value").textContent = helpers.formatMoney(entry.amount);
        });
        totalElement.textContent = helpers.formatMoney(total);
    }
    WalletMovementForm.updateMovementTotals = updateMovementTotals;
    function readMovement(card, helpers) {
        const counts = helpers.denominations.map(value => helpers.numeric(card.querySelector('[data-denom="' + value + '"]').value));
        const digital = helpers.numeric(card.querySelector(".digital-input").value);
        const account = card.querySelector(".account-input").value.trim();
        return { account, counts, digital, amount: helpers.entryAmount({ counts, digital }) };
    }
    WalletMovementForm.readMovement = readMovement;
})(WalletMovementForm || (WalletMovementForm = {}));
globalThis.WalletMovementForm = WalletMovementForm;
