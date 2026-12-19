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
    function parseDigitalCents(raw) {
        if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) {
            throw new Error("Enter a valid digital amount using whole cents.");
        }
        const [whole = "", fraction = ""] = raw.split(".");
        const cents = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
        if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
            throw new Error("Enter a valid digital amount using whole cents.");
        }
        return Number(cents);
    }
    WalletReconciliationController.parseDigitalCents = parseDigitalCents;
    function prepareReconciliationGrid(type) {
        const form = getElement("reconcileForm");
        const cashSection = getElement("reconcileCashSection");
        const denominations = getElement("reconcileDenominations");
        const digitalSection = getElement("reconcileDigitalSection");
        const result = getElement("reconcileResult");
        form.style.display = "grid";
        form.style.gridTemplateColumns = "repeat(3, minmax(0, 1fr))";
        form.style.columnGap = "9px";
        form.style.rowGap = "9px";
        [
            form.querySelector("h2"),
            form.querySelector(".form-note"),
            form.querySelector("label.field-label"),
            result,
            form.querySelector(".dialog-actions")
        ].forEach(element => {
            if (element)
                element.style.gridColumn = "1 / -1";
        });
        // Flatten the existing cash section and denomination grid into the dialog's
        // shared grid so the nine physical rows and Digital row are true peers.
        cashSection.style.display = type === "digital" ? "none" : "contents";
        denominations.style.display = "contents";
        const cashHeading = cashSection.querySelector("h3");
        if (cashHeading)
            cashHeading.hidden = true;
        const digitalHeading = digitalSection.querySelector("h3");
        if (digitalHeading)
            digitalHeading.hidden = true;
        digitalSection.style.gridColumn = "1 / -1";
        digitalSection.style.marginTop = "0";
        getElement("reconcileDigitalCount").setAttribute("aria-label", "Digital amount counted in PHP pesos");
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
            result.hidden = false;
            return;
        }
        prepareReconciliationGrid(detail.type);
        result.hidden = false;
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
                const countedCents = parseDigitalCents(raw);
                const expectedCents = Math.round(detail.digital * 100);
                if (!Number.isSafeInteger(expectedCents) || expectedCents < 0) {
                    result.textContent = "The recorded digital balance is invalid.";
                    return;
                }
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
        getElement("reconcileResult").textContent = "";
        getElement("reconcileResult").hidden = true;
        const selected = dependencies.getAccountComposition()[accountSelect.value];
        prepareReconciliationGrid(selected?.type);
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
