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
        const counts = entry?.counts;
        const hasCash = Array.isArray(counts) && counts.some(value => numeric(value) !== 0);
        const hasDigital = numeric(entry?.digital) !== 0;
        return hasCash && hasDigital ? "mixed" : hasCash ? "cash" : "digital";
    }
    WalletDomain.inferMovementMode = inferMovementMode;
    function buildDigitalTransfer(source, destination, amount, denominations) {
        const from = String(source ?? "").trim();
        const to = String(destination ?? "").trim();
        const value = typeof amount === "number" ? amount : Number(String(amount ?? "").trim());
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
    function validateTransactionRecord(item, denominations) {
        if (!item || typeof item !== "object" || Array.isArray(item))
            throw new Error("A transaction must be an object.");
        const record = item;
        if (typeof record.id !== "string" || !record.id.trim())
            throw new Error("Every transaction needs a non-empty id.");
        if (typeof record.description !== "string" || !record.description.trim())
            throw new Error("Every transaction needs a description.");
        if (typeof record.date !== "string" || !record.date.trim())
            throw new Error("Every transaction needs a date.");
        if (!Array.isArray(record.entries) || !record.entries.length)
            throw new Error("Every transaction needs at least one partition movement.");
        const entries = record.entries.map((value, index) => {
            if (!value || typeof value !== "object" || Array.isArray(value))
                throw new Error("Movement " + (index + 1) + " is invalid.");
            const entry = value;
            if (typeof entry.account !== "string" || !entry.account.trim())
                throw new Error("Movement " + (index + 1) + " needs a partition name.");
            if (!Array.isArray(entry.counts) || entry.counts.length !== denominations.length)
                throw new Error("Movement " + (index + 1) + " must contain exactly nine denomination counts.");
            const counts = entry.counts.map(value => {
                const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
                if (!Number.isSafeInteger(number))
                    throw new Error("Denomination counts must be whole numbers; use a negative count for cash outflow.");
                return number;
            });
            const digital = typeof entry.digital === "number" ? entry.digital : typeof entry.digital === "string" && entry.digital.trim() ? Number(entry.digital) : NaN;
            if (!Number.isFinite(digital))
                throw new Error("Digital amounts must be finite numbers.");
            const cashAmount = counts.reduce((sum, count, i) => sum + count * denominations[i], 0);
            if (!Number.isSafeInteger(cashAmount))
                throw new Error("The calculated physical cash amount exceeds the safe integer range.");
            const amount = cashAmount + digital;
            const cents = amount * 100;
            const roundedCents = Math.round(cents);
            if (!Number.isSafeInteger(roundedCents) || Math.abs(cents - roundedCents) > 1e-7)
                throw new Error("The calculated movement amount must use whole cents within the safe precision range.");
            return { ...entry, account: entry.account.trim(), counts, digital, amount };
        });
        return { ...record, description: record.description.trim(), entries };
    }
    WalletDomain.validateTransactionRecord = validateTransactionRecord;
    function validateBackup(data, denominations) {
        if (!data || typeof data !== "object" || Array.isArray(data)) {
            throw new Error("This is not a supported Wallet Money Tracker version 1 backup.");
        }
        const backup = data;
        if (backup.app !== "Wallet Money Tracker" || backup.version !== 1 || !Array.isArray(backup.transactions)) {
            throw new Error("This is not a supported Wallet Money Tracker version 1 backup.");
        }
        const seen = new Set();
        const records = backup.transactions.map(record => validateTransactionRecord(record, denominations));
        for (const record of records) {
            if (seen.has(record.id))
                throw new Error("The backup contains duplicate transaction ids.");
            seen.add(record.id);
        }
        return records;
    }
    WalletDomain.validateBackup = validateBackup;
    function stableSerialize(value) {
        if (Array.isArray(value))
            return "[" + value.map(stableSerialize).join(",") + "]";
        if (value && typeof value === "object") {
            const record = value;
            return "{" + Object.keys(record).sort().map(key => JSON.stringify(key) + ":" + stableSerialize(record[key])).join(",") + "}";
        }
        return JSON.stringify(value);
    }
    WalletDomain.stableSerialize = stableSerialize;
    function planBackupRestore(existing, incoming) {
        const byId = new Map(existing.map(item => [item.id, item]));
        const toAdd = [];
        let skipped = 0;
        for (const record of incoming) {
            const current = byId.get(record.id);
            if (current && stableSerialize(current) !== stableSerialize(record)) {
                throw new Error("Backup id conflict for “" + record.id + "”. No data was changed.");
            }
            if (current)
                skipped++;
            else
                toAdd.push(record);
        }
        return { toAdd, skipped };
    }
    WalletDomain.planBackupRestore = planBackupRestore;
})(WalletDomain || (WalletDomain = {}));
if (typeof module !== "undefined" && module.exports) {
    module.exports = WalletDomain;
}
