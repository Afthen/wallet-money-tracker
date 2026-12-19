"use strict";
var WalletReconciliationController;
(function (WalletReconciliationController) {
    let pendingReview = null;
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
            description: "Balance reconciliation: " + input.displayName,
            movement,
            beforeTotalCents: Number(before),
            afterTotalCents: Number(after),
            deltaTotalCents: Number(delta)
        };
    }
    WalletReconciliationController.buildCorrectionMovement = buildCorrectionMovement;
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
        pendingReview = null;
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
            // The preview remains read-only until the user explicitly reviews and confirms.
            result.innerHTML = output.join("") + '<div class="dialog-actions"><button type="button" class="secondary-button" data-reconciliation-action="review">Review adjustment</button></div>';
        }
        catch (error) {
            result.textContent = errorMessage(error);
        }
    }
    WalletReconciliationController.refresh = refresh;
    async function handleAction(event, dependencies) {
        const target = event.target;
        if (!target)
            return;
        const button = target.closest("[data-reconciliation-action]");
        if (!button)
            return;
        const action = button.dataset.reconciliationAction;
        const result = getElement("reconcileResult");
        if (action === "cancel") {
            pendingReview = null;
            refresh(dependencies);
            return;
        }
        if (action === "review") {
            try {
                const account = getElement("reconcileAccount").value;
                const detail = dependencies.getAccountComposition()[account];
                if (!account || !detail)
                    throw new Error("Choose a partition.");
                const inputs = [...getElement("reconcileDenominations").querySelectorAll("[data-count-denom]")];
                const rawCounts = inputs.map(input => input.value.trim());
                const expectedCounts = detail.type === "digital" ? Array(9).fill(0) : detail.counts.slice();
                const countedCounts = detail.type === "digital" ? Array(9).fill(0) : rawCounts.map(Number);
                if (detail.type !== "digital") {
                    if (rawCounts.length !== 9 || rawCounts.some(value => value === ""))
                        throw new Error("Enter all nine denomination counts to compare.");
                    WalletDomain.calculateCashReconciliation(detail.counts, rawCounts, dependencies.denominations);
                    if (countedCounts.some(value => !Number.isSafeInteger(value) || value < 0))
                        throw new Error("Counted cash must use non-negative whole numbers.");
                }
                const expectedDigitalCents = detail.type === "physical" ? 0 : Math.round(detail.digital * 100);
                if (!Number.isSafeInteger(expectedDigitalCents) || expectedDigitalCents < 0)
                    throw new Error("The recorded digital balance is invalid.");
                const countedDigitalCents = detail.type === "physical" ? 0 : parseDigitalCents(getElement("reconcileDigitalCount").value.trim());
                const operationId = globalThis.crypto?.randomUUID?.() || "reconciliation-" + Date.now() + "-" + Math.random().toString(36).slice(2);
                const now = new Date();
                const createdAt = now.toISOString();
                const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
                const totalCents = (counts, digitalCents) => {
                    const cashCents = counts.reduce((sum, count, index) => sum + count * dependencies.denominations[index] * 100, 0);
                    const total = cashCents + digitalCents;
                    if (!Number.isSafeInteger(cashCents) || !Number.isSafeInteger(total))
                        throw new Error("The reconciliation total exceeds the safe integer range.");
                    return total;
                };
                pendingReview = {
                    input: {
                        operationId,
                        expected: {
                            account,
                            displayName: detail.displayName,
                            partitionType: detail.type,
                            counts: expectedCounts,
                            digitalCents: expectedDigitalCents
                        },
                        countedCounts,
                        countedDigitalCents,
                        date,
                        createdAt
                    },
                    displayName: detail.displayName,
                    beforeTotalCents: totalCents(expectedCounts, expectedDigitalCents),
                    afterTotalCents: totalCents(countedCounts, countedDigitalCents)
                };
                result.innerHTML =
                    '<p>Confirm the counted balance for <strong>' + dependencies.escapeHTML(detail.displayName) + '</strong>?</p>' +
                        '<p>Recorded: ' + dependencies.formatMoney(pendingReview.beforeTotalCents / 100) +
                        ' · Counted: ' + dependencies.formatMoney(pendingReview.afterTotalCents / 100) + '</p>' +
                        '<div class="dialog-actions"><button type="button" class="secondary-button" data-reconciliation-action="cancel">Cancel</button>' +
                        '<button type="button" class="primary-button" data-reconciliation-action="confirm">Confirm reconciliation</button></div>';
            }
            catch (error) {
                result.textContent = errorMessage(error);
            }
            return;
        }
        if (action === "confirm" && pendingReview) {
            button.disabled = true;
            try {
                const applied = await dependencies.applyReconciliation(pendingReview.input);
                await dependencies.refreshState();
                pendingReview = null;
                getElement("reconcileDialog").close();
                dependencies.toast(applied.status === "already_applied" ? "This reconciliation was already applied." : "Balances reconciled.");
            }
            catch (error) {
                result.innerHTML =
                    '<p>' + dependencies.escapeHTML(errorMessage(error)) + '</p>' +
                        '<div class="dialog-actions"><button type="button" class="secondary-button" data-reconciliation-action="cancel">Return to count</button>' +
                        '<button type="button" class="primary-button" data-reconciliation-action="confirm">Retry confirmation</button></div>';
            }
        }
    }
    WalletReconciliationController.handleAction = handleAction;
    function open(preselectedAccount, dependencies) {
        pendingReview = null;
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
