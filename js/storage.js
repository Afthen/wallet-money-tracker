"use strict";
var WalletStorage;
(function (WalletStorage) {
    const DB_NAME = "wallet-money-tracker";
    const DB_VERSION = 2;
    const STORE = "transactions";
    const META = "metadata";
    const ACCOUNT_SUMMARIES = "accountSummaries";
    let database;
    let resolveDateKey = value => String(value ?? "");
    function requireDatabase() {
        if (!database)
            throw new Error("Database is not open.");
        return database;
    }
    function transactionCompletion(tx, failedMessage, abortedMessage) {
        return new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error(failedMessage));
            tx.onabort = () => reject(tx.error || new Error(abortedMessage));
        });
    }
    function accountKeyPart(account) {
        let encoded = "";
        for (let index = 0; index < account.length; index++) {
            encoded += account.charCodeAt(index).toString(16).padStart(4, "0");
        }
        return encoded;
    }
    function recentKey(record) {
        if (record.imported)
            return "0|" + String(record.sourceRow || 0).padStart(16, "0");
        return "1|" + String(record.createdAt || "");
    }
    function withIndexes(record) {
        const dateKey = resolveDateKey(record.date);
        const accounts = [...new Set(record.entries.map(entry => entry.account))];
        return {
            ...record,
            dateKey,
            accountDateKeys: accounts.map(account => accountKeyPart(account) + "|" + dateKey),
            sortKey: recentKey(record)
        };
    }
    function addRecordDelta(deltas, record, direction) {
        if (!Array.isArray(record.entries) || record.entries.length === 0) {
            throw new Error("A stored transaction must contain at least one movement.");
        }
        const seen = new Set();
        for (const entry of record.entries) {
            const account = String(entry.account ?? "");
            if (!account.trim())
                throw new Error("A stored movement is missing its partition name.");
            if (!Array.isArray(entry.counts) || entry.counts.length !== 9) {
                throw new Error("A stored movement must contain exactly nine denomination counts.");
            }
            let delta = deltas.get(account);
            if (!delta) {
                delta = { counts: Array(9).fill(0), digitalCents: 0, transactionCount: 0 };
                deltas.set(account, delta);
            }
            for (let index = 0; index < 9; index++) {
                const count = Number(entry.counts?.[index] ?? 0);
                if (!Number.isSafeInteger(count))
                    throw new Error("A stored denomination count is not a safe integer.");
                delta.counts[index] = (delta.counts[index] ?? 0) + direction * count;
                if (!Number.isSafeInteger(delta.counts[index]))
                    throw new Error("A partition denomination total exceeded the safe integer range.");
            }
            const digitalAmount = Number(entry.digital ?? 0);
            const scaledDigital = digitalAmount * 100;
            const digitalCents = Math.round(scaledDigital);
            if (!Number.isFinite(digitalAmount) || !Number.isSafeInteger(digitalCents) || Math.abs(scaledDigital - digitalCents) > 1e-7) {
                throw new Error("A stored digital amount is not a safe whole-cent value.");
            }
            delta.digitalCents += direction * digitalCents;
            if (!Number.isSafeInteger(delta.digitalCents))
                throw new Error("A partition digital total exceeded the safe integer range.");
            seen.add(account);
        }
        for (const account of seen) {
            const delta = deltas.get(account);
            delta.transactionCount += direction;
        }
    }
    function addRecordToSummaryMap(summaries, record) {
        const deltas = new Map();
        addRecordDelta(deltas, record, 1);
        for (const [account, delta] of deltas) {
            const summary = summaries.get(account) || {
                account,
                counts: Array(9).fill(0),
                digitalCents: 0,
                transactionCount: 0
            };
            for (let index = 0; index < 9; index++) {
                summary.counts[index] = (summary.counts[index] ?? 0) + (delta.counts[index] ?? 0);
                if (!Number.isSafeInteger(summary.counts[index]))
                    throw new Error("A partition denomination total exceeded the safe integer range.");
            }
            summary.digitalCents += delta.digitalCents;
            summary.transactionCount += delta.transactionCount;
            if (!Number.isSafeInteger(summary.digitalCents) || !Number.isSafeInteger(summary.transactionCount)) {
                throw new Error("A partition summary exceeded the safe integer range.");
            }
            summaries.set(account, summary);
        }
    }
    function writeSummaryDeltas(tx, deltas) {
        const store = tx.objectStore(ACCOUNT_SUMMARIES);
        for (const [account, delta] of deltas) {
            const request = store.get(account);
            request.onsuccess = () => {
                const current = request.result;
                const summary = current || {
                    account,
                    counts: Array(9).fill(0),
                    digitalCents: 0,
                    transactionCount: 0
                };
                for (let index = 0; index < 9; index++) {
                    summary.counts[index] = (summary.counts[index] ?? 0) + (delta.counts[index] ?? 0);
                    if (!Number.isSafeInteger(summary.counts[index])) {
                        tx.abort();
                        return;
                    }
                }
                summary.digitalCents += delta.digitalCents;
                summary.transactionCount += delta.transactionCount;
                if (!Number.isSafeInteger(summary.digitalCents) || !Number.isSafeInteger(summary.transactionCount) || summary.transactionCount < 0) {
                    tx.abort();
                    return;
                }
                if (summary.transactionCount === 0)
                    store.delete(account);
                else
                    store.put(summary);
            };
            request.onerror = () => tx.abort();
        }
    }
    function writeBulkRestoreSummaryDeltas(tx, deltas) {
        if (!deltas.size)
            return;
        if (deltas.size < 8) {
            writeSummaryDeltas(tx, deltas);
            return;
        }
        const store = tx.objectStore(ACCOUNT_SUMMARIES);
        const countRequest = store.count();
        countRequest.onsuccess = () => {
            const existingCount = countRequest.result;
            if (existingCount < 16 || deltas.size * 2 < existingCount) {
                writeSummaryDeltas(tx, deltas);
                return;
            }
            const allRequest = store.getAll();
            allRequest.onsuccess = () => {
                const current = new Map(allRequest.result.map(summary => [summary.account, summary]));
                for (const [account, delta] of deltas) {
                    const summary = current.get(account) || {
                        account,
                        counts: Array(9).fill(0),
                        digitalCents: 0,
                        transactionCount: 0
                    };
                    for (let index = 0; index < 9; index++) {
                        summary.counts[index] = (summary.counts[index] ?? 0) + (delta.counts[index] ?? 0);
                        if (!Number.isSafeInteger(summary.counts[index])) {
                            tx.abort();
                            return;
                        }
                    }
                    summary.digitalCents += delta.digitalCents;
                    summary.transactionCount += delta.transactionCount;
                    if (!Number.isSafeInteger(summary.digitalCents) || !Number.isSafeInteger(summary.transactionCount) || summary.transactionCount < 0) {
                        tx.abort();
                        return;
                    }
                    if (summary.transactionCount === 0)
                        store.delete(account);
                    else
                        store.put(summary);
                }
            };
            allRequest.onerror = () => tx.abort();
        };
        countRequest.onerror = () => tx.abort();
    }
    function adjustTransactionCount(tx, difference) {
        if (!difference)
            return;
        const store = tx.objectStore(META);
        const request = store.get("transactionCount");
        request.onsuccess = () => {
            const current = Number(request.result?.value ?? 0);
            const next = current + difference;
            if (!Number.isSafeInteger(next) || next < 0) {
                tx.abort();
                return;
            }
            store.put({ key: "transactionCount", value: next });
        };
        request.onerror = () => tx.abort();
    }
    function updateHasHistoricalData(tx, items) {
        if (!items.some(item => item.imported))
            return;
        tx.objectStore(META).put({ key: "hasHistoricalData", value: true });
    }
    function cursorRows(store, indexName, range, direction, limit) {
        return new Promise((resolve, reject) => {
            const rows = [];
            const request = store.index(indexName).openCursor(range, direction);
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor || rows.length >= limit) {
                    resolve(rows);
                    return;
                }
                rows.push(cursor.value);
                cursor.continue();
            };
            request.onerror = () => reject(request.error);
        });
    }
    function openDatabase(dateKeyResolver = value => String(value ?? "")) {
        resolveDateKey = dateKeyResolver;
        database?.close();
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = event => {
                const upgraded = request.result;
                const upgrade = request.transaction;
                if (!upgrade) {
                    reject(new Error("IndexedDB upgrade transaction was unavailable."));
                    return;
                }
                const transactions = upgraded.objectStoreNames.contains(STORE)
                    ? upgrade.objectStore(STORE)
                    : upgraded.createObjectStore(STORE, { keyPath: "id" });
                if (!upgraded.objectStoreNames.contains(META))
                    upgraded.createObjectStore(META, { keyPath: "key" });
                if (!upgraded.objectStoreNames.contains(ACCOUNT_SUMMARIES))
                    upgraded.createObjectStore(ACCOUNT_SUMMARIES, { keyPath: "account" });
                if (event.oldVersion < 2) {
                    if (!transactions.indexNames.contains("byDate"))
                        transactions.createIndex("byDate", "dateKey");
                    if (!transactions.indexNames.contains("byAccountDate"))
                        transactions.createIndex("byAccountDate", "accountDateKeys", { multiEntry: true });
                    if (!transactions.indexNames.contains("byRecent"))
                        transactions.createIndex("byRecent", "sortKey");
                    const summaryStore = upgrade.objectStore(ACCOUNT_SUMMARIES);
                    summaryStore.clear();
                    const metadataStore = upgrade.objectStore(META);
                    const summaries = new Map();
                    let transactionCount = 0;
                    let hasHistoricalData = false;
                    const cursorRequest = transactions.openCursor();
                    cursorRequest.onerror = () => upgrade.abort();
                    cursorRequest.onsuccess = () => {
                        const cursor = cursorRequest.result;
                        if (!cursor) {
                            for (const summary of summaries.values())
                                summaryStore.put(summary);
                            metadataStore.put({ key: "transactionCount", value: transactionCount });
                            metadataStore.put({ key: "accountSummaryVersion", value: 1 });
                            metadataStore.put({ key: "hasHistoricalData", value: hasHistoricalData });
                            return;
                        }
                        try {
                            const record = cursor.value;
                            cursor.update(withIndexes(record));
                            addRecordToSummaryMap(summaries, record);
                            transactionCount++;
                            hasHistoricalData ||= record.imported === true;
                            cursor.continue();
                        }
                        catch {
                            upgrade.abort();
                        }
                    };
                }
            };
            request.onsuccess = () => {
                database = request.result;
                database.onversionchange = () => {
                    database?.close();
                    database = undefined;
                };
                resolve();
            };
            request.onerror = () => reject(request.error || new Error("Could not open the local database."));
            request.onblocked = () => reject(new Error("Database upgrade is blocked by another open Wallet Money Tracker tab."));
        });
    }
    WalletStorage.openDatabase = openDatabase;
    function getMeta(key) {
        return new Promise((resolve, reject) => {
            const request = requireDatabase().transaction(META, "readonly").objectStore(META).get(key);
            request.onsuccess = () => resolve(request.result?.value);
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.getMeta = getMeta;
    function setMeta(key, value) {
        const tx = requireDatabase().transaction(META, "readwrite");
        tx.objectStore(META).put({ key, value });
        return transactionCompletion(tx, "Could not save local metadata.", "Saving local metadata was interrupted.");
    }
    WalletStorage.setMeta = setMeta;
    function getAllTransactions() {
        return new Promise((resolve, reject) => {
            const request = requireDatabase().transaction(STORE, "readonly").objectStore(STORE).getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.getAllTransactions = getAllTransactions;
    function getTransaction(id) {
        return new Promise((resolve, reject) => {
            const request = requireDatabase().transaction(STORE, "readonly").objectStore(STORE).get(id);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.getTransaction = getTransaction;
    function getTransactionsByIds(ids) {
        if (!ids.length)
            return Promise.resolve([]);
        return new Promise((resolve, reject) => {
            const tx = requireDatabase().transaction(STORE, "readonly");
            const store = tx.objectStore(STORE);
            const results = [];
            let remaining = ids.length;
            for (const id of ids) {
                const request = store.get(id);
                request.onsuccess = () => {
                    if (request.result)
                        results.push(request.result);
                    remaining--;
                    if (remaining === 0)
                        resolve(results);
                };
                request.onerror = () => reject(request.error);
            }
        });
    }
    WalletStorage.getTransactionsByIds = getTransactionsByIds;
    function getAccountSummaries() {
        return new Promise((resolve, reject) => {
            const request = requireDatabase().transaction(ACCOUNT_SUMMARIES, "readonly").objectStore(ACCOUNT_SUMMARIES).getAll();
            request.onsuccess = () => resolve((request.result || []).sort((a, b) => a.account.localeCompare(b.account)));
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.getAccountSummaries = getAccountSummaries;
    async function getTransactionCount() {
        return Number(await getMeta("transactionCount") || 0);
    }
    WalletStorage.getTransactionCount = getTransactionCount;
    function getRecentTransactions(limit = 50) {
        const safeLimit = Math.max(0, Math.floor(limit));
        if (!safeLimit)
            return Promise.resolve([]);
        return new Promise((resolve, reject) => {
            const store = requireDatabase().transaction(STORE, "readonly").objectStore(STORE);
            cursorRows(store, "byRecent", null, "prev", safeLimit).then(resolve, reject);
        });
    }
    WalletStorage.getRecentTransactions = getRecentTransactions;
    function searchTransactions(query, limit = 50, account, start, end) {
        const needle = query.trim().toLowerCase();
        const safeLimit = Math.max(0, Math.floor(limit));
        if (!needle || !safeLimit)
            return Promise.resolve({ records: [], total: 0 });
        return new Promise((resolve, reject) => {
            const store = requireDatabase().transaction(STORE, "readonly").objectStore(STORE);
            const dateBounded = Boolean(start || end);
            const indexName = dateBounded ? (account ? "byAccountDate" : "byDate") : (account ? "byAccountDate" : "byRecent");
            const prefix = account ? accountKeyPart(account) + "|" : "";
            const range = dateBounded
                ? account
                    ? IDBKeyRange.bound(prefix + (start || ""), prefix + (end || "\uffff"))
                    : IDBKeyRange.bound(start || "", end || "\uffff")
                : account ? IDBKeyRange.bound(prefix, prefix + "\uffff") : null;
            const request = store.index(indexName).openCursor(range, "prev");
            const records = [];
            let total = 0;
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) {
                    resolve({ records, total });
                    return;
                }
                const record = cursor.value;
                const descriptionMatch = String(record.description || "").toLowerCase().includes(needle);
                const accountMatch = (record.entries || []).some(entry => String(entry.account || "").toLowerCase().includes(needle));
                if (descriptionMatch || accountMatch) {
                    total++;
                    if (records.length < safeLimit)
                        records.push(record);
                }
                cursor.continue();
            };
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.searchTransactions = searchTransactions;
    function getRecentTransactionsByAccount(account, limit = 50) {
        const safeLimit = Math.max(0, Math.floor(limit));
        if (!safeLimit)
            return Promise.resolve([]);
        const prefix = accountKeyPart(account) + "|";
        const range = IDBKeyRange.bound(prefix, prefix + "\uffff");
        return new Promise((resolve, reject) => {
            const store = requireDatabase().transaction(STORE, "readonly").objectStore(STORE);
            cursorRows(store, "byAccountDate", range, "prev", safeLimit).then(resolve, reject);
        });
    }
    WalletStorage.getRecentTransactionsByAccount = getRecentTransactionsByAccount;
    async function getTransactionsByDateRange(start, end, account, limit = 50) {
        const safeLimit = Math.max(0, Math.floor(limit));
        const store = requireDatabase().transaction(STORE, "readonly").objectStore(STORE);
        const indexName = account ? "byAccountDate" : "byDate";
        const range = account
            ? IDBKeyRange.bound(accountKeyPart(account) + "|" + (start || ""), accountKeyPart(account) + "|" + (end || "\uffff"))
            : IDBKeyRange.bound(start || "", end || "\uffff");
        const index = store.index(indexName);
        const [records, total] = await Promise.all([
            cursorRows(store, indexName, range, "prev", safeLimit),
            new Promise((resolve, reject) => {
                const request = index.count(range);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            })
        ]);
        return { records, total };
    }
    WalletStorage.getTransactionsByDateRange = getTransactionsByDateRange;
    function saveTransaction(item) {
        const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META], "readwrite");
        const transactions = tx.objectStore(STORE);
        const request = transactions.get(item.id);
        request.onsuccess = () => {
            const previous = request.result;
            const deltas = new Map();
            try {
                if (previous)
                    addRecordDelta(deltas, previous, -1);
                addRecordDelta(deltas, item, 1);
            }
            catch {
                tx.abort();
                return;
            }
            transactions.put(withIndexes(item));
            writeSummaryDeltas(tx, deltas);
            if (!previous)
                adjustTransactionCount(tx, 1);
            updateHasHistoricalData(tx, [item]);
        };
        request.onerror = () => tx.abort();
        return transactionCompletion(tx, "Could not save transaction.", "Saving transaction was interrupted.");
    }
    WalletStorage.saveTransaction = saveTransaction;
    function commitLegacyImport(items, metadata) {
        const tx = requireDatabase().transaction([STORE, META, ACCOUNT_SUMMARIES], "readwrite");
        const transactions = tx.objectStore(STORE);
        const deltas = new Map();
        try {
            for (const item of items) {
                transactions.add(withIndexes(item));
                addRecordDelta(deltas, item, 1);
            }
        }
        catch {
            tx.abort();
            return transactionCompletion(tx, "Historical import failed.", "Import was interrupted.");
        }
        writeSummaryDeltas(tx, deltas);
        adjustTransactionCount(tx, items.length);
        tx.objectStore(META).put({ key: "legacyImportComplete", value: metadata });
        updateHasHistoricalData(tx, items);
        return transactionCompletion(tx, "Historical import failed.", "Import was interrupted.");
    }
    WalletStorage.commitLegacyImport = commitLegacyImport;
    function commitBackupRestore(items, importComplete, hasHistoricalData, restoredCount) {
        const tx = requireDatabase().transaction([STORE, META, ACCOUNT_SUMMARIES], "readwrite");
        const transactions = tx.objectStore(STORE);
        const deltas = new Map();
        try {
            for (const item of items) {
                transactions.add(withIndexes(item));
                addRecordDelta(deltas, item, 1);
            }
        }
        catch {
            tx.abort();
            return transactionCompletion(tx, "Restore transaction failed.", "Restore was interrupted.");
        }
        writeBulkRestoreSummaryDeltas(tx, deltas);
        adjustTransactionCount(tx, items.length);
        if (importComplete || hasHistoricalData) {
            tx.objectStore(META).put({
                key: "legacyImportComplete",
                value: importComplete || { restoredAt: new Date().toISOString(), count: restoredCount, source: "JSON backup restore" }
            });
        }
        if (hasHistoricalData || items.some(item => item.imported)) {
            tx.objectStore(META).put({ key: "hasHistoricalData", value: true });
        }
        return transactionCompletion(tx, "Restore transaction failed.", "Restore was interrupted.");
    }
    WalletStorage.commitBackupRestore = commitBackupRestore;
    function restoreDeletedTransaction(item) {
        const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META], "readwrite");
        const transactions = tx.objectStore(STORE);
        const request = transactions.get(item.id);
        request.onsuccess = () => {
            if (request.result) {
                tx.abort();
                return;
            }
            const deltas = new Map();
            try {
                addRecordDelta(deltas, item, 1);
            }
            catch {
                tx.abort();
                return;
            }
            transactions.add(withIndexes(item));
            writeSummaryDeltas(tx, deltas);
            adjustTransactionCount(tx, 1);
            updateHasHistoricalData(tx, [item]);
        };
        request.onerror = () => tx.abort();
        return transactionCompletion(tx, "Could not restore transaction.", "Undo was interrupted.");
    }
    WalletStorage.restoreDeletedTransaction = restoreDeletedTransaction;
    function deleteTransaction(id) {
        const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META], "readwrite");
        const transactions = tx.objectStore(STORE);
        const request = transactions.get(id);
        request.onsuccess = () => {
            const previous = request.result;
            if (!previous)
                return;
            const deltas = new Map();
            try {
                addRecordDelta(deltas, previous, -1);
            }
            catch {
                tx.abort();
                return;
            }
            transactions.delete(id);
            writeSummaryDeltas(tx, deltas);
            adjustTransactionCount(tx, -1);
        };
        request.onerror = () => tx.abort();
        return transactionCompletion(tx, "Could not delete transaction.", "Deleting transaction was interrupted.");
    }
    WalletStorage.deleteTransaction = deleteTransaction;
    function rebuildAccountSummaries() {
        const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META], "readwrite");
        const transactions = tx.objectStore(STORE);
        const summaryStore = tx.objectStore(ACCOUNT_SUMMARIES);
        const metadataStore = tx.objectStore(META);
        const summaries = new Map();
        let transactionCount = 0;
        let hasHistoricalData = false;
        summaryStore.clear();
        const request = transactions.openCursor();
        request.onerror = () => tx.abort();
        request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) {
                for (const summary of summaries.values())
                    summaryStore.put(summary);
                metadataStore.put({ key: "transactionCount", value: transactionCount });
                metadataStore.put({ key: "accountSummaryVersion", value: 1 });
                metadataStore.put({ key: "hasHistoricalData", value: hasHistoricalData });
                return;
            }
            try {
                const record = cursor.value;
                cursor.update(withIndexes(record));
                addRecordToSummaryMap(summaries, record);
                transactionCount++;
                hasHistoricalData ||= record.imported === true;
                cursor.continue();
            }
            catch {
                tx.abort();
            }
        };
        return transactionCompletion(tx, "Could not rebuild account summaries.", "Summary rebuild was interrupted.");
    }
    WalletStorage.rebuildAccountSummaries = rebuildAccountSummaries;
})(WalletStorage || (WalletStorage = {}));
globalThis.WalletStorage = WalletStorage;
