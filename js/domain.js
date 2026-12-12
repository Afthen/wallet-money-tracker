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
            const previous = previousByPartition.get(entry.account)?.shift();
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
    function createBackupV2(transactions, exportedAt, denominations) {
        const accounts = [];
        const accountIndexes = new Map();
        const tuples = transactions.map(input => {
            const record = validateTransactionRecord(input, denominations);
            const entries = record.entries.map(entry => {
                let accountIndex = accountIndexes.get(entry.account);
                if (accountIndex === undefined) {
                    accountIndex = accounts.length;
                    accounts.push(entry.account);
                    accountIndexes.set(entry.account, accountIndex);
                }
                if (entry.sourceAmount !== undefined && !isFiniteCents(entry.sourceAmount))
                    throw new Error("Movement source amount metadata is invalid.");
                return [accountIndex, [...entry.counts], entry.digital, typeof entry.sourceAmount === "number" ? entry.sourceAmount : null];
            });
            if (record.createdAt !== undefined && typeof record.createdAt !== "string")
                throw new Error("Transaction createdAt metadata is invalid.");
            const importedFlag = record.imported === undefined ? 0 : record.imported === true ? 2 : record.imported === false ? 1 : -1;
            if (importedFlag < 0)
                throw new Error("Transaction import metadata must be boolean.");
            if (record.sourceRow !== undefined && (typeof record.sourceRow !== "number" || !Number.isSafeInteger(record.sourceRow) || record.sourceRow < 0))
                throw new Error("Transaction source row metadata is invalid.");
            if (record.sourceNetAmount !== undefined && !isFiniteCents(record.sourceNetAmount))
                throw new Error("Transaction source net amount is invalid.");
            return [record.id, record.date, record.description, importedFlag, typeof record.createdAt === "string" ? record.createdAt : null,
                typeof record.sourceRow === "number" ? record.sourceRow : null, typeof record.sourceNetAmount === "number" ? record.sourceNetAmount : null, entries];
        });
        if (typeof exportedAt !== "string")
            throw new Error("Backup export timestamp must be text.");
        return { app: "Wallet Money Tracker", version: 2, exportedAt, accounts, transactions: tuples };
    }
    WalletDomain.createBackupV2 = createBackupV2;
    function isFiniteCents(value) {
        if (typeof value !== "number" || !Number.isFinite(value))
            return false;
        const cents = value * 100, rounded = Math.round(cents);
        return Number.isSafeInteger(rounded) && Math.abs(cents - rounded) <= 1e-7;
    }
    function validateBackup(data, denominations) {
        const invalid = () => { throw new Error("This is not a supported Wallet Money Tracker version 2 backup."); };
        if (!data || typeof data !== "object" || Array.isArray(data))
            invalid();
        const backup = data;
        if (backup.app !== "Wallet Money Tracker" || backup.version !== 2 || typeof backup.exportedAt !== "string" ||
            !Array.isArray(backup.accounts) || !Array.isArray(backup.transactions))
            invalid();
        const accounts = backup.accounts, accountSet = new Set();
        for (const account of accounts) {
            if (typeof account !== "string" || !account.trim() || account !== account.trim() || accountSet.has(account))
                throw new Error("The backup contains an invalid or duplicate account dictionary entry.");
            accountSet.add(account);
        }
        const seen = new Set();
        return backup.transactions.map((value, transactionIndex) => {
            if (!Array.isArray(value) || value.length !== 8)
                throw new Error("Transaction tuple " + (transactionIndex + 1) + " must contain exactly eight fields.");
            const [id, date, description, flags, createdAt, sourceRow, sourceNetAmount, rawEntries] = value;
            if (typeof id !== "string" || !id.trim() || typeof date !== "string" || typeof description !== "string")
                throw new Error("Transaction tuple " + (transactionIndex + 1) + " has invalid identity or text fields.");
            if (!Number.isSafeInteger(flags) || (flags !== 0 && flags !== 1 && flags !== 2))
                throw new Error("Transaction tuple " + (transactionIndex + 1) + " has invalid metadata flags.");
            if (createdAt !== null && typeof createdAt !== "string")
                throw new Error("Transaction createdAt metadata is invalid.");
            if (sourceRow !== null && (!Number.isSafeInteger(sourceRow) || sourceRow < 0))
                throw new Error("Transaction source row metadata is invalid.");
            if (sourceNetAmount !== null && !isFiniteCents(sourceNetAmount))
                throw new Error("Transaction source net amount is invalid.");
            if (!Array.isArray(rawEntries) || rawEntries.length === 0)
                throw new Error("Every transaction needs at least one partition movement.");
            const entries = rawEntries.map((rawEntry, movementIndex) => {
                if (!Array.isArray(rawEntry) || rawEntry.length !== 4)
                    throw new Error("Movement tuple " + (movementIndex + 1) + " in transaction " + id + " must contain exactly four fields.");
                const [accountIndex, counts, digital, sourceAmount] = rawEntry;
                if (!Number.isSafeInteger(accountIndex) || accountIndex < 0 || accountIndex >= accounts.length)
                    throw new Error("Movement tuple " + (movementIndex + 1) + " references an invalid account dictionary index.");
                if (!Array.isArray(counts) || counts.length !== denominations.length)
                    throw new Error("Movement tuple " + (movementIndex + 1) + " must contain exactly nine denomination counts.");
                if (typeof digital !== "number" || !Number.isFinite(digital))
                    throw new Error("Digital amounts must be finite numbers.");
                if (sourceAmount !== null && !isFiniteCents(sourceAmount))
                    throw new Error("Movement source amount metadata is invalid.");
                const entry = { account: accounts[accountIndex], counts, digital };
                if (sourceAmount !== null)
                    entry.sourceAmount = sourceAmount;
                return entry;
            });
            const record = { id, date, description, entries };
            if (flags !== 0)
                record.imported = flags === 2;
            if (createdAt !== null)
                record.createdAt = createdAt;
            if (sourceRow !== null)
                record.sourceRow = sourceRow;
            if (sourceNetAmount !== null)
                record.sourceNetAmount = sourceNetAmount;
            const checked = validateTransactionRecord(record, denominations);
            if (seen.has(checked.id))
                throw new Error("The backup contains duplicate transaction ids.");
            seen.add(checked.id);
            return checked;
        });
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
        const comparable = (value) => {
            const record = { ...value };
            // These fields are rebuildable IndexedDB projections, not owner-authored ledger data.
            delete record.dateKey;
            delete record.accountDateKeys;
            delete record.sortKey;
            if (Array.isArray(record.entries)) {
                record.entries = record.entries.map(value => {
                    if (!value || typeof value !== "object" || Array.isArray(value))
                        return value;
                    const movement = { ...value };
                    delete movement.amount;
                    return movement;
                });
            }
            return record;
        };
        const byId = new Map(existing.map(item => [item.id, item]));
        const toAdd = [];
        let skipped = 0;
        for (const record of incoming) {
            const current = byId.get(record.id);
            if (current && stableSerialize(comparable(current)) !== stableSerialize(comparable(record))) {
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
    function parseLegacyTSV(text, denominations) {
        const normalizedText = text.replace(/^\uFEFF/, "");
        if (/=ArrayFormula\s*\(/i.test(normalizedText.slice(0, 12000))) {
            throw new Error("This is the formula-version spreadsheet export, not the plaintext transaction export. Choose the plaintext/TSV export to import historical transactions.");
        }
        const lines = normalizedText.split(/\r?\n/);
        const result = [];
        let currentDate = "";
        let current = null;
        let sequence = 0;
        for (let i = 2; i < lines.length; i++) {
            const columns = lines[i].split("\t");
            while (columns.length < 15)
                columns.push("");
            if (columns[0].trim())
                currentDate = columns[0].trim();
            const description = columns[1].trim();
            const account = columns[2].trim();
            if (description) {
                current = {
                    id: "legacy-" + (++sequence),
                    date: currentDate || "Date not recorded",
                    description,
                    entries: [],
                    imported: true,
                    sourceRow: i + 1,
                    sourceNetAmount: moneyNumber(columns[14])
                };
                result.push(current);
            }
            if (!current)
                continue;
            const counts = denominations.map((_, index) => numeric(columns[3 + index]));
            const digital = moneyNumber(columns[12]);
            const calculated = counts.reduce((sum, count, index) => sum + count * denominations[index], 0) + digital;
            const sourceAmount = moneyNumber(columns[13]);
            if (calculated === 0 && sourceAmount === 0)
                continue;
            // Merged spreadsheet cells export their value only in the top-left cell.
            // Match the formula summary: use the current description when Partition is blank.
            const effectiveAccount = account || description || current.description;
            current.entries.push({
                account: effectiveAccount,
                counts,
                digital,
                amount: calculated,
                sourceAmount
            });
        }
        return result.filter(item => item.entries.length > 0).map(item => validateTransactionRecord(item, denominations));
    }
    WalletDomain.parseLegacyTSV = parseLegacyTSV;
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
