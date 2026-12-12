"use strict";
var WalletDomain;
(function (WalletDomain) {
    function numeric(value) {
        const number = Number(String(value ?? "").trim());
        return Number.isFinite(number) ? number : 0;
    }
    WalletDomain.numeric = numeric;
    function moneyNumber(value) {
        const raw = String(value ?? "").trim();
        if (!raw || raw === "—" || raw === "-")
            return 0;
        const negative = /\(.*\)/.test(raw) || /^-/.test(raw);
        const number = Number(raw.replace(/[₱,\s()]/g, ""));
        return Number.isFinite(number) ? (negative ? -Math.abs(number) : number) : 0;
    }
    WalletDomain.moneyNumber = moneyNumber;
    const asFiniteNumber = (value) => {
        const number = Number(String(value ?? "").trim());
        return Number.isFinite(number) ? number : 0;
    };
    function calculateCashReconciliation(expectedCounts, countedCounts, denominations) {
        if (!Array.isArray(expectedCounts) || expectedCounts.length !== denominations.length ||
            !Array.isArray(countedCounts) || countedCounts.length !== denominations.length) {
            throw new Error("A cash count must include all nine denominations.");
        }
        const expectedValues = expectedCounts;
        const countedValues = countedCounts;
        const counted = countedValues.map(value => {
            const number = typeof value === "number" ? value : Number(String(value ?? "").trim());
            if (!Number.isSafeInteger(number) || number < 0) {
                throw new Error("Counted cash must use non-negative whole numbers.");
            }
            return number;
        });
        const expected = expectedValues.map(asFiniteNumber);
        const expectedTotal = expected.reduce((sum, count, index) => sum + count * denominations[index], 0);
        const countedTotal = counted.reduce((sum, count, index) => sum + count * denominations[index], 0);
        const differences = counted.map((count, index) => count - expected[index]);
        const denominationDetails = differences.map((difference, index) => ({
            denomination: denominations[index],
            expected: expected[index],
            counted: counted[index],
            difference
        }));
        return { expectedTotal, countedTotal, variance: countedTotal - expectedTotal, differences, denominationDetails };
    }
    WalletDomain.calculateCashReconciliation = calculateCashReconciliation;
    function entryAmount(entry, denominations) {
        const counts = Array.isArray(entry.counts) ? entry.counts : [];
        return counts.reduce((sum, count, index) => sum + asFiniteNumber(count) * denominations[index], 0) + asFiniteNumber(entry.digital);
    }
    WalletDomain.entryAmount = entryAmount;
    function transactionNet(item, denominations) {
        return item.entries.reduce((sum, entry) => sum + entryAmount(entry, denominations), 0);
    }
    WalletDomain.transactionNet = transactionNet;
    function getAccountComposition(records, denominations) {
        const accounts = Object.create(null);
        records.forEach(item => item.entries.forEach(entry => {
            const account = accounts[entry.account] ?? (accounts[entry.account] = {
                counts: Array(denominations.length).fill(0),
                digital: 0,
                cash: 0,
                total: 0
            });
            const counts = Array.isArray(entry.counts) ? entry.counts : [];
            counts.forEach((count, index) => {
                if (index < denominations.length)
                    account.counts[index] = account.counts[index] + numeric(count);
            });
            account.digital += numeric(entry.digital);
        }));
        Object.values(accounts).forEach(account => {
            account.cash = account.counts.reduce((sum, count, index) => sum + count * denominations[index], 0);
            account.total = account.cash + account.digital;
        });
        return accounts;
    }
    WalletDomain.getAccountComposition = getAccountComposition;
    function getTotalComposition(records, denominations) {
        const accounts = Object.values(getAccountComposition(records, denominations));
        const cash = accounts.reduce((sum, account) => sum + account.cash, 0);
        const digital = accounts.reduce((sum, account) => sum + account.digital, 0);
        return { cash, digital, total: cash + digital };
    }
    WalletDomain.getTotalComposition = getTotalComposition;
    function inferMovementMode(entry) {
        const counts = entry === null || entry === void 0 ? void 0 : entry.counts;
        const hasCash = Array.isArray(counts) && counts.some(value => numeric(value) !== 0);
        const hasDigital = numeric(entry === null || entry === void 0 ? void 0 : entry.digital) !== 0;
        return hasCash && hasDigital ? "mixed" : hasCash ? "cash" : "digital";
    }
    WalletDomain.inferMovementMode = inferMovementMode;
    function buildDigitalTransfer(source, destination, amount, denominations) {
        const from = String(source !== null && source !== void 0 ? source : "").trim();
        const to = String(destination !== null && destination !== void 0 ? destination : "").trim();
        const value = typeof amount === "number" ? amount : Number(String(amount !== null && amount !== void 0 ? amount : "").trim());
        if (!from || !to)
            throw new Error("Choose both a source and destination partition.");
        if (from.toLocaleLowerCase() === to.toLocaleLowerCase())
            throw new Error("Source and destination must be different partitions.");
        if (!Number.isFinite(value) || value <= 0)
            throw new Error("Enter a transfer amount greater than zero.");
        const counts = Array(denominations.length).fill(0);
        return [
            { account: from, counts: [...counts], digital: -value, amount: -value },
            { account: to, counts: [...counts], digital: value, amount: value }
        ];
    }
    WalletDomain.buildDigitalTransfer = buildDigitalTransfer;
})(WalletDomain || (WalletDomain = {}));
if (typeof module !== "undefined" && module.exports) {
    module.exports = WalletDomain;
}
