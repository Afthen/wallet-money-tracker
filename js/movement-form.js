"use strict";
var WalletMovementForm;
(function (WalletMovementForm) {
    function setMovementMode(card, mode) {
        card.querySelector(".movement-mode").value = mode;
        card.querySelector(".digital-field").hidden = mode === "cash";
        const denominations = card.querySelector(".denom-details");
        denominations.hidden = mode === "digital";
        denominations.open = mode !== "digital";
    }
    WalletMovementForm.setMovementMode = setMovementMode;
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
        const mode = card.querySelector(".movement-mode").value;
        const counts = mode === "digital"
            ? Array(helpers.denominations.length).fill(0)
            : helpers.denominations.map(value => helpers.numeric(card.querySelector('[data-denom="' + value + '"]').value));
        const digital = mode === "cash" ? 0 : helpers.numeric(card.querySelector(".digital-input").value);
        const account = card.querySelector(".account-input").value.trim();
        return { account, counts, digital, amount: helpers.entryAmount({ counts, digital }) };
    }
    WalletMovementForm.readMovement = readMovement;
})(WalletMovementForm || (WalletMovementForm = {}));
globalThis.WalletMovementForm = WalletMovementForm;
