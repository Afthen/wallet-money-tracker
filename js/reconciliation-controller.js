"use strict";
var WalletReconciliationController;
(function (WalletReconciliationController) {
    function getElement(id) {
        const element = document.getElementById(id);
        if (!element)
            throw new Error("Missing reconciliation element: " + id);
        return element;
    }
    function errorMessage(error) {
        return error instanceof Error ? error.message : String(error);
    }
    function refresh(dependencies) {
        const account = getElement("reconcileAccount").value;
        const inputs = [...getElement("reconcileDenominations").querySelectorAll("[data-count-denom]")];
        const values = inputs.map(input => input.value.trim());
        const digitalInput = getElement("reconcileDigitalCount");
        const result = getElement("reconcileResult");
        const detail = dependencies.getAccountComposition()[account];
        if (!account || !detail) {
            result.textContent = "Choose a partition.";
            return;
        }
        try {
            const output = [];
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
                const value = Number(raw);
                const cents = value * 100;
                const countedCents = Math.round(cents);
                if (!Number.isFinite(value) || !Number.isSafeInteger(countedCents) || Math.abs(cents - countedCents) > 1e-7) {
                    result.textContent = "Enter a valid digital amount using whole cents.";
                    return;
                }
                const expectedCents = Math.round(detail.digital * 100);
                output.push(WalletView.renderDigitalReconciliationResult(expectedCents, countedCents, { formatMoney: dependencies.formatMoney }));
            }
            result.innerHTML = output.join("");
        }
        catch (error) {
            result.textContent = errorMessage(error);
        }
    }
    WalletReconciliationController.refresh = refresh;
    function open(preselectedAccount, dependencies) {
        const accounts = Object.entries(dependencies.getAccountComposition())
            .sort(([, a], [, b]) => a.displayName.localeCompare(b.displayName))
            .map(([account, detail]) => ({ account, displayName: detail.displayName }));
        const accountKeys = accounts.map(item => item.account);
        const controls = WalletView.renderReconciliationControls(accounts, dependencies.denominations, dependencies.escapeHTML);
        const accountSelect = getElement("reconcileAccount");
        accountSelect.innerHTML = controls.accountsHTML;
        if (accountKeys.includes(preselectedAccount))
            accountSelect.value = preselectedAccount;
        else {
            const firstAccount = accountKeys[0];
            if (firstAccount !== undefined)
                accountSelect.value = firstAccount;
        }
        getElement("reconcileDenominations").innerHTML = controls.denominationsHTML;
        getElement("reconcileDigitalCount").value = "";
        getElement("reconcileResult").textContent = "Enter the counted balance to compare.";
        const selected = dependencies.getAccountComposition()[accountSelect.value];
        getElement("reconcileCashSection").hidden = selected?.type === "digital";
        getElement("reconcileDigitalSection").hidden = selected?.type === "physical";
        if (!accountKeys.length) {
            dependencies.toast("Create a partition before reconciling balances");
            return;
        }
        getElement("reconcileDialog").showModal();
        (selected?.type === "digital"
            ? getElement("reconcileDigitalCount")
            : getElement("reconcileDenominations").querySelector("input"))?.focus();
    }
    WalletReconciliationController.open = open;
})(WalletReconciliationController || (WalletReconciliationController = {}));
