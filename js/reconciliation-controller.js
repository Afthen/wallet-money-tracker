"use strict";
var WalletReconciliationController;
(function (WalletReconciliationController) {
    let pendingCorrection = null;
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
    function buildCorrectionMovement(input) {
        if (!input.account.trim() || !input.displayName.trim()) {
            throw new Error("A reconciliation correction needs a partition identity and display name.");
        }
        if (input.expectedCounts.length !== input.denominations.length ||
            input.countedCounts.length !== input.denominations.length ||
            input.denominations.length !== 9) {
            throw new Error("Reconciliation must contain all nine denomination counts.");
        }
        if (!Number.isSafeInteger(input.expectedDigitalCents) || input.expectedDigitalCents < 0 ||
            !Number.isSafeInteger(input.countedDigitalCents) || input.countedDigitalCents < 0) {
            throw new Error("Digital reconciliation values must be non-negative whole cents.");
        }
        let expectedCashCents = 0n;
        let countedCashCents = 0n;
        const differences = [];
        for (let index = 0; index < input.denominations.length; index += 1) {
            const denomination = input.denominations[index];
            const expected = input.expectedCounts[index];
            const counted = input.countedCounts[index];
            if (denomination === undefined || expected === undefined || counted === undefined ||
                !Number.isSafeInteger(denomination) || denomination <= 0 ||
                !Number.isSafeInteger(expected) || expected < 0 ||
                !Number.isSafeInteger(counted) || counted < 0) {
                throw new Error("Cash reconciliation counts must be non-negative whole numbers.");
            }
            const difference = counted - expected;
            if (!Number.isSafeInteger(difference)) {
                throw new Error("The reconciliation correction exceeds the safe integer range.");
            }
            differences.push(difference);
            expectedCashCents += BigInt(expected) * BigInt(denomination) * 100n;
            countedCashCents += BigInt(counted) * BigInt(denomination) * 100n;
        }
        const before = expectedCashCents + BigInt(input.expectedDigitalCents);
        const after = countedCashCents + BigInt(input.countedDigitalCents);
        const delta = after - before;
        const maximum = BigInt(Number.MAX_SAFE_INTEGER);
        if (before > maximum || after > maximum || delta > maximum || delta < -maximum) {
            throw new Error("The reconciliation total exceeds the safe integer range.");
        }
        const digitalDeltaCents = input.countedDigitalCents - input.expectedDigitalCents;
        if (!Number.isSafeInteger(digitalDeltaCents)) {
            throw new Error("The reconciliation correction exceeds the safe integer range.");
        }
        const hasDifference = digitalDeltaCents !== 0 || differences.some(value => value !== 0);
        const movement = hasDifference
            ? {
                account: input.account,
                displayName: input.displayName,
                counts: differences,
                digital: digitalDeltaCents / 100,
                amount: Number(delta) / 100
            }
            : null;
        return {
            description: "Balance reconciliation",
            movement,
            beforeTotalCents: Number(before),
            afterTotalCents: Number(after),
            deltaTotalCents: Number(delta)
        };
    }
    WalletReconciliationController.buildCorrectionMovement = buildCorrectionMovement;
    function refresh(dependencies) {
        pendingCorrection = null;
        const account = getElement("reconcileAccount").value;
        const detail = dependencies.getAccountComposition()[account];
        const result = getElement("reconcileResult");
        if (!account || !detail) {
            result.textContent = "Choose a partition.";
            result.hidden = false;
            return;
        }
        try {
            const rawCounts = [...getElement("reconcileDenominations")
                    .querySelectorAll("[data-count-denom]")].map(input => input.value.trim());
            const expectedCounts = detail.type === "digital" ? Array(9).fill(0) : detail.counts.slice();
            let countedCounts;
            if (detail.type === "digital") {
                countedCounts = Array(9).fill(0);
            }
            else {
                if (rawCounts.length !== 9 || rawCounts.some(value => value === "")) {
                    result.textContent = "Enter all nine denomination counts.";
                    result.hidden = false;
                    return;
                }
                countedCounts = rawCounts.map(value => {
                    const count = Number(value);
                    if (!Number.isSafeInteger(count) || count < 0) {
                        throw new Error("Cash counts must be non-negative whole numbers.");
                    }
                    return count;
                });
            }
            const expectedDigitalCents = detail.type === "physical" ? 0 : Math.round(detail.digital * 100);
            if (!Number.isSafeInteger(expectedDigitalCents) || expectedDigitalCents < 0) {
                throw new Error("The recorded digital balance is invalid.");
            }
            const countedDigitalCents = detail.type === "physical"
                ? 0
                : parseDigitalCents(getElement("reconcileDigitalCount").value.trim());
            const correction = buildCorrectionMovement({
                account,
                displayName: detail.displayName,
                expectedCounts,
                countedCounts,
                expectedDigitalCents,
                countedDigitalCents,
                denominations: dependencies.denominations
            });
            pendingCorrection = { account, result: correction };
            const hasCorrection = dependencies.hasCorrection(account);
            const action = correction.movement
                ? hasCorrection ? "update" : "add"
                : hasCorrection ? "remove" : "";
            const actionLabel = action === "update"
                ? "Update correction"
                : action === "remove"
                    ? "Remove correction"
                    : "Add correction to transaction";
            const delta = correction.deltaTotalCents;
            const deltaLabel = (delta > 0 ? "+" : "") + dependencies.formatMoney(delta / 100);
            const varianceClass = delta === 0 ? "balanced" : "unbalanced";
            const balanceNote = correction.movement && delta === 0
                ? "Total value is unchanged, but the cash denomination composition differs."
                : correction.movement
                    ? "This adjustment will be added to the transaction above. It is saved only when you save the transaction."
                    : "The counted balance matches the recorded balance.";
            result.innerHTML =
                '<div class="reconcile-totals">' +
                    '<div><span>Recorded</span><b>' + dependencies.formatMoney(correction.beforeTotalCents / 100) + '</b></div>' +
                    '<div><span>Counted</span><b>' + dependencies.formatMoney(correction.afterTotalCents / 100) + '</b></div>' +
                    '</div>' +
                    '<strong class="reconcile-variance ' + varianceClass + '">Adjustment ' + deltaLabel + '</strong>' +
                    '<p class="reconcile-match-note">' + dependencies.escapeHTML(balanceNote) + '</p>' +
                    (action
                        ? '<button type="button" class="secondary-button reconcile-add-button" data-reconciliation-action="' + action + '">' + actionLabel + '</button>'
                        : '<p class="reconcile-match-note">No adjustment needed.</p>');
            result.hidden = false;
        }
        catch (error) {
            pendingCorrection = null;
            result.textContent = errorMessage(error);
            result.hidden = false;
        }
    }
    WalletReconciliationController.refresh = refresh;
    function handleAction(event, dependencies) {
        const target = event.target;
        const button = target?.closest("[data-reconciliation-action]");
        if (!button || !pendingCorrection)
            return;
        const action = button.dataset.reconciliationAction;
        if (action !== "add" && action !== "update" && action !== "remove")
            return;
        try {
            const movement = action === "remove" ? null : pendingCorrection.result.movement;
            dependencies.addCorrection(movement, pendingCorrection.account, pendingCorrection.result.description);
            dependencies.toast(action === "remove"
                ? "Correction removed from transaction"
                : action === "update"
                    ? "Correction updated in transaction"
                    : "Correction added to transaction");
            refresh(dependencies);
            const result = getElement("reconcileResult");
            const note = action === "remove"
                ? "The correction was removed from the transaction draft."
                : "The correction is in the transaction draft. Save the transaction to record it.";
            result.insertAdjacentHTML("beforeend", '<p class="reconcile-match-note">' + dependencies.escapeHTML(note) + '</p>');
        }
        catch (error) {
            const result = getElement("reconcileResult");
            result.textContent = errorMessage(error);
            result.hidden = false;
        }
    }
    WalletReconciliationController.handleAction = handleAction;
    function open(preselectedAccount, dependencies) {
        pendingCorrection = null;
        const accounts = Object.entries(dependencies.getAccountComposition())
            .filter(([, detail]) => !detail.isRetired)
            .sort(([, a], [, b]) => a.displayName.localeCompare(b.displayName))
            .map(([account, detail]) => ({ account, displayName: detail.displayName }));
        const accountKeys = accounts.map(item => item.account);
        const controls = WalletView.renderReconciliationControls(accounts, dependencies.denominations, dependencies.escapeHTML);
        const accountSelect = getElement("reconcileAccount");
        accountSelect.innerHTML = controls.accountsHTML;
        if (accountKeys.includes(preselectedAccount))
            accountSelect.value = preselectedAccount;
        else if (accountKeys[0] !== undefined)
            accountSelect.value = accountKeys[0];
        getElement("reconcileDenominations").innerHTML = controls.denominationsHTML;
        getElement("reconcileDigitalCount").value = "";
        getElement("reconcileResult").textContent = "";
        getElement("reconcileResult").hidden = true;
        getElement("reconciliationPanel").hidden = false;
        if (!accountKeys.length) {
            getElement("reconciliationPanel").hidden = true;
            dependencies.toast("Create a partition before reconciling balances");
            return;
        }
        const selected = dependencies.getAccountComposition()[accountSelect.value];
        getElement("reconcileCashSection").hidden = selected?.type === "digital";
        getElement("reconcileDigitalSection").hidden = selected?.type === "physical";
        const focusTarget = selected?.type === "digital"
            ? getElement("reconcileDigitalCount")
            : getElement("reconcileDenominations").querySelector("input");
        focusTarget?.focus();
        refresh(dependencies);
    }
    WalletReconciliationController.open = open;
    function close() {
        pendingCorrection = null;
        getElement("reconciliationPanel").hidden = true;
    }
    WalletReconciliationController.close = close;
})(WalletReconciliationController || (WalletReconciliationController = {}));
globalThis.WalletReconciliationController = WalletReconciliationController;
