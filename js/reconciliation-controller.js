"use strict";
var WalletReconciliationController;
(function (WalletReconciliationController) {
    function getElement(id) {
        const element = document.getElementById(id);
        if (!element)
            throw new Error("Missing cash-reconciliation element: " + id);
        return element;
    }
    function errorMessage(error) {
        return error instanceof Error ? error.message : String(error);
    }
    function refresh(dependencies) {
        const account = getElement("reconcileAccount").value;
        const inputs = [...getElement("reconcileDenominations").querySelectorAll("[data-count-denom]")];
        const values = inputs.map(input => input.value.trim());
        const result = getElement("reconcileResult");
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
        }
        catch (error) {
            result.textContent = errorMessage(error);
        }
    }
    WalletReconciliationController.refresh = refresh;
    function open(preselectedAccount, dependencies) {
        const names = Object.keys(dependencies.getAccountComposition()).sort((a, b) => a.localeCompare(b));
        const controls = WalletView.renderReconciliationControls(names, dependencies.denominations, dependencies.escapeHTML);
        const accountSelect = getElement("reconcileAccount");
        accountSelect.innerHTML = controls.accountsHTML;
        if (names.includes(preselectedAccount))
            accountSelect.value = preselectedAccount;
        getElement("reconcileDenominations").innerHTML = controls.denominationsHTML;
        getElement("reconcileResult").textContent = "Enter all nine denomination counts to compare.";
        if (!names.length) {
            dependencies.toast("Import or add a partition before reconciling cash");
            return;
        }
        getElement("reconcileDialog").showModal();
        getElement("reconcileDenominations").querySelector("input")?.focus();
    }
    WalletReconciliationController.open = open;
})(WalletReconciliationController || (WalletReconciliationController = {}));
