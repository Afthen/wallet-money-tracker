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
    const invalidPartitionCharacters = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u;
    function canonicalPartitionKey(value) {
        const raw = typeof value === "string" ? value : String(value ?? "");
        return raw.normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
    }
    WalletDomain.canonicalPartitionKey = canonicalPartitionKey;
    function validatePartitionName(value) {
        if (typeof value !== "string")
            throw new Error("Partition names must be text.");
        const displayName = value.trim();
        if (!displayName)
            throw new Error("Enter a partition name.");
        if (Array.from(displayName).length > 80)
            throw new Error("Partition names must be 80 characters or fewer.");
        if (invalidPartitionCharacters.test(displayName))
            throw new Error("Partition names cannot contain control or bidirectional formatting characters.");
        const account = canonicalPartitionKey(displayName);
        if (!account)
            throw new Error("Enter a partition name.");
        return { account, displayName };
    }
    WalletDomain.validatePartitionName = validatePartitionName;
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
            const accountKey = canonicalPartitionKey(entry.account);
            if (!accountKey)
                throw new Error("A partition movement has no canonical identity.");
            const displayName = typeof entry.displayName === "string" && entry.displayName.trim()
                ? entry.displayName
                : String(entry.account).trim();
            const account = accounts[accountKey] ?? (accounts[accountKey] = {
                displayName,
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
    function validateMovementType(type, entry) {
        if (type !== "physical" && type !== "digital" && type !== "mixed") {
            throw new Error("Choose a valid partition type.");
        }
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            throw new Error("A valid movement is required.");
        }
        const movement = entry;
        const hasCash = Array.isArray(movement.counts) && movement.counts.some(value => numeric(value) !== 0);
        const hasDigital = numeric(movement.digital) !== 0;
        if (type === "physical" && hasDigital) {
            throw new Error("Physical partitions cannot contain digital movements.");
        }
        if (type === "digital" && hasCash) {
            throw new Error("Digital partitions cannot contain physical cash movements.");
        }
    }
    WalletDomain.validateMovementType = validateMovementType;
    function buildDigitalTransfer(source, destination, amount, denominations) {
        const from = validatePartitionName(source);
        const to = validatePartitionName(destination);
        const value = typeof amount === "number" ? amount : Number(String(amount ?? "").trim());
        if (from.account === to.account)
            throw new Error("Source and destination must be different partitions.");
        if (!Number.isFinite(value) || value <= 0)
            throw new Error("Enter a transfer amount greater than zero.");
        const counts = Array(denominations.length).fill(0);
        return [
            { account: from.account, displayName: from.displayName, counts: [...counts], digital: -value, amount: -value },
            { account: to.account, displayName: to.displayName, counts: [...counts], digital: value, amount: value }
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
            const accountIdentity = validatePartitionName(entry.account);
            const displayName = typeof entry.displayName === "string" && entry.displayName.trim()
                ? entry.displayName
                : entry.account;
            const partition = validatePartitionName(displayName);
            if (partition.account !== accountIdentity.account) {
                throw new Error("A movement has inconsistent partition identity and display name.");
            }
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
            return { ...entry, account: partition.account, displayName: partition.displayName, counts, digital, amount };
        });
        return { ...record, description: record.description.trim(), entries };
    }
    WalletDomain.validateTransactionRecord = validateTransactionRecord;
    function mergeEditedTransaction(current, description, date, editedEntries, denominations) {
        const previousByPartition = new Map();
        current.entries.forEach(entry => {
            if (!previousByPartition.has(entry.account))
                previousByPartition.set(entry.account, []);
            previousByPartition.get(entry.account).push(entry);
        });
        const entries = editedEntries.map(entry => {
            if (!entry.account)
                throw new Error("Every movement needs a partition name.");
            const accountKey = canonicalPartitionKey(entry.account);
            const previous = previousByPartition.get(accountKey)?.shift();
            return previous ? { ...previous, ...entry } : entry;
        });
        return validateTransactionRecord({ ...current, description, date, entries }, denominations);
    }
    WalletDomain.mergeEditedTransaction = mergeEditedTransaction;
    function createTransactionRecord(id, date, description, entries, createdAt, denominations) {
        return validateTransactionRecord({
            id,
            date,
            description,
            entries,
            imported: false,
            createdAt
        }, denominations);
    }
    WalletDomain.createTransactionRecord = createTransactionRecord;
    function sortTransactions(records) {
        return [...records].sort((a, b) => {
            if (a.imported !== b.imported)
                return a.imported ? -1 : 1;
            if (a.imported && b.imported)
                return Number(a.sourceRow || 0) - Number(b.sourceRow || 0);
            return Date.parse(String(a.createdAt || 0)) - Date.parse(String(b.createdAt || 0));
        });
    }
    WalletDomain.sortTransactions = sortTransactions;
    function transactionDateKey(value) {
        const raw = String(value ?? "").trim();
        const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        let year, month, day;
        if (iso) {
            year = Number(iso[1]);
            month = Number(iso[2]);
            day = Number(iso[3]);
        }
        else {
            const legacy = raw.match(/^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s*)?([A-Za-z]{3})\s+(\d{1,2})(?:,\s*(\d{4}))?$/i);
            if (!legacy)
                return "";
            const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
            month = months[legacy[1].toLowerCase()];
            day = Number(legacy[2]);
            year = legacy[3] ? Number(legacy[3]) : 2026;
        }
        if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day))
            return "";
        const date = new Date(Date.UTC(year, month - 1, day));
        if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day)
            return "";
        return String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
    }
    WalletDomain.transactionDateKey = transactionDateKey;
    function matchesDateRange(value, start = "", end = "") {
        if (!start && !end)
            return true;
        const key = transactionDateKey(value);
        return Boolean(key) && (!start || key >= start) && (!end || key <= end);
    }
    WalletDomain.matchesDateRange = matchesDateRange;
    function localDateString(date = new Date()) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return year + "-" + month + "-" + day;
    }
    WalletDomain.localDateString = localDateString;
    function getRecentDescriptions(records, limit = 8) {
        const maximum = Number.isSafeInteger(limit) ? Math.max(0, limit) : 8;
        if (maximum === 0)
            return [];
        const seen = new Set();
        const descriptions = [];
        for (const record of [...records].reverse()) {
            const description = typeof record.description === "string" ? record.description.trim() : "";
            if (!description)
                continue;
            const key = description.toLowerCase();
            if (seen.has(key))
                continue;
            seen.add(key);
            descriptions.push(description);
            if (descriptions.length >= maximum)
                break;
        }
        return descriptions;
    }
    WalletDomain.getRecentDescriptions = getRecentDescriptions;
    function goalDateParts(value) {
        const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
        if (!match)
            throw new Error("Goal dates must use YYYY-MM-DD.");
        const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
        const check = new Date(Date.UTC(year, month - 1, day));
        if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day)
            throw new Error("Enter a valid goal date.");
        return [year, month, day];
    }
    function goalDateKey(year, month, day) {
        return String(year).padStart(4, "0") + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
    }
    function goalOccurrenceDates(startDate, targetDate, schedule) {
        const [sy, sm, sd] = goalDateParts(startDate), [ty, tm, td] = goalDateParts(targetDate);
        const start = Date.UTC(sy, sm - 1, sd), target = Date.UTC(ty, tm - 1, td);
        if (target < start || !schedule || schedule.frequency === "none")
            return [];
        const result = [];
        if (schedule.frequency === "daily") {
            for (let time = start; time <= target; time += 86400000) {
                const date = new Date(time);
                result.push(goalDateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()));
            }
            return result;
        }
        if (schedule.frequency === "weekly") {
            const weekday = Number.isInteger(schedule.weekday) && schedule.weekday >= 0 && schedule.weekday <= 6 ? schedule.weekday : new Date(start).getUTCDay();
            const offset = (weekday - new Date(start).getUTCDay() + 7) % 7;
            for (let time = start + offset * 86400000; time <= target; time += 7 * 86400000) {
                const date = new Date(time);
                result.push(goalDateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()));
            }
            return result;
        }
        if (schedule.frequency === "monthly") {
            const requestedDay = Number.isInteger(schedule.monthDay) ? Math.min(31, Math.max(1, schedule.monthDay)) : sd;
            for (let year = sy, month = sm; year < ty || (year === ty && month <= tm);) {
                const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate(), day = Math.min(requestedDay, lastDay);
                const time = Date.UTC(year, month - 1, day);
                if (time >= start && time <= target)
                    result.push(goalDateKey(year, month, day));
                month++;
                if (month === 13) {
                    month = 1;
                    year++;
                }
            }
            return result;
        }
        throw new Error("Choose a valid goal contribution schedule.");
    }
    WalletDomain.goalOccurrenceDates = goalOccurrenceDates;
    /** Rounds a suggested top-up up to a step that suits its size: 5, 10, 50 or 100 pesos. */
    function roundContribution(cents) {
        const step = cents < 10000 ? 500 : cents < 100000 ? 1000 : cents < 1000000 ? 5000 : 10000;
        return Math.ceil(cents / step) * step;
    }
    WalletDomain.roundContribution = roundContribution;
    function calculateGoalRecovery(targetCents, savedCents, occurrenceDates, paidDates, today, preferredCents = 0) {
        if (!Number.isSafeInteger(targetCents) || targetCents <= 0 || !Number.isSafeInteger(savedCents) || savedCents < 0 || !Number.isSafeInteger(preferredCents) || preferredCents < 0)
            throw new Error("Goal amounts must be non-negative whole cents, with a positive target.");
        goalDateParts(today);
        const remainingCents = Math.max(0, targetCents - savedCents), unpaid = occurrenceDates.filter(date => !paidDates.has(date));
        const dueDates = unpaid.filter(date => date <= today), futureDates = unpaid.filter(date => date > today);
        const perOccurrenceCents = preferredCents || (unpaid.length ? roundContribution(Math.ceil(remainingCents / unpaid.length)) : remainingCents);
        const catchUpCents = Math.min(remainingCents, dueDates.length * perOccurrenceCents);
        const missedDates = dueDates.filter(date => date < today), upcoming = unpaid.filter(date => date >= today);
        const nextCents = Math.min(remainingCents, (missedDates.length + 1) * perOccurrenceCents);
        const spreadCents = upcoming.length ? Math.min(remainingCents, roundContribution(Math.ceil(remainingCents / upcoming.length))) : remainingCents;
        const onTrack = remainingCents === 0 || (futureDates.length > 0 && savedCents + futureDates.length * perOccurrenceCents >= targetCents);
        return { occurrenceDates: [...occurrenceDates], dueDates, futureDates, nextDueDate: dueDates[0] || futureDates[0] || null, remainingCents, perOccurrenceCents, catchUpCents, spreadCents, onTrack, missedDates, nextCents, upcomingDates: upcoming };
    }
    WalletDomain.calculateGoalRecovery = calculateGoalRecovery;
    function formatMoney(value) {
        return new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0);
    }
    WalletDomain.formatMoney = formatMoney;
    function signedMoney(value) {
        return (value > 0 ? "+" : "") + formatMoney(value);
    }
    WalletDomain.signedMoney = signedMoney;
    function escapeHTML(value) {
        const replacements = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
        return String(value ?? "").replace(/[&<>"']/g, char => replacements[char]);
    }
    WalletDomain.escapeHTML = escapeHTML;
})(WalletDomain || (WalletDomain = {}));
if (typeof module !== "undefined" && module.exports) {
    module.exports = WalletDomain;
}
