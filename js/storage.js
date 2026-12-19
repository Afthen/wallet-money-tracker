"use strict";
/// <reference path="../types/reconciliation-controller.d.ts" />
var WalletStorage;
(function (WalletStorage) {
    const DB_NAME = "wallet-money-tracker";
    const DB_VERSION = 4;
    const STORE = "transactions";
    const META = "metadata";
    const ACCOUNT_SUMMARIES = "accountSummaries";
    const PARTITIONS = "partitions";
    let database;
    async function requestPersistentStorage(storageManager = typeof navigator === "undefined" ? undefined : navigator.storage) {
        if (!storageManager || typeof storageManager.persist !== "function" ||
            typeof storageManager.persisted !== "function") {
            return { supported: false, persisted: false };
        }
        try {
            let persisted = await storageManager.persisted();
            if (!persisted) {
                await storageManager.persist();
                persisted = await storageManager.persisted();
            }
            return { supported: true, persisted };
        }
        catch {
            return { supported: true, persisted: false };
        }
    }
    WalletStorage.requestPersistentStorage = requestPersistentStorage;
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
    function normalizeStoredMovement(entry) {
        const displayName = String(entry.displayName ?? entry.account ?? "").trim();
        const account = WalletDomain.canonicalPartitionKey(displayName);
        if (!account)
            throw new Error("A stored movement is missing its partition name.");
        if (entry.displayName && WalletDomain.canonicalPartitionKey(String(entry.account ?? "")) !== account) {
            throw new Error("A stored movement has an inconsistent partition identity.");
        }
        return { ...entry, account, displayName };
    }
    function withIndexes(record, entriesAreNormalized = false, preserveDateAndSortKeys = false) {
        const dateKey = preserveDateAndSortKeys && typeof record.dateKey === "string"
            ? record.dateKey
            : resolveDateKey(record.date);
        const entries = entriesAreNormalized ? record.entries : record.entries.map(normalizeStoredMovement);
        const indexedRecord = { ...record, entries };
        const accountDateKeys = [];
        for (const entry of entries) {
            const key = accountKeyPart(entry.account) + "|" + dateKey;
            if (!accountDateKeys.includes(key))
                accountDateKeys.push(key);
        }
        return {
            ...indexedRecord,
            dateKey,
            accountDateKeys,
            sortKey: preserveDateAndSortKeys && typeof record.sortKey === "string" ? record.sortKey : recentKey(record)
        };
    }
    function addRecordDelta(deltas, record, direction) {
        if (!Array.isArray(record.entries) || record.entries.length === 0) {
            throw new Error("A stored transaction must contain at least one movement.");
        }
        const seen = new Set();
        for (const rawEntry of record.entries) {
            const entry = normalizeStoredMovement(rawEntry);
            const account = entry.account;
            if (!Array.isArray(entry.counts) || entry.counts.length !== 9) {
                throw new Error("A stored movement must contain exactly nine denomination counts.");
            }
            let delta = deltas.get(account);
            if (!delta) {
                delta = { displayName: entry.displayName || account, counts: Array(9).fill(0), digitalCents: 0, transactionCount: 0 };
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
            seen?.add(account);
        }
        for (const account of seen) {
            const delta = deltas.get(account);
            delta.transactionCount += direction;
        }
    }
    function displayOrderKey(record) {
        return record.imported
            ? "0|" + String(record.sourceRow || 0).padStart(16, "0") + "|" + record.id
            : "1|" + String(record.createdAt || "") + "|" + record.id;
    }
    function addRecordToSummaryMap(summaries, record) {
        if (!Array.isArray(record.entries) || record.entries.length === 0) {
            throw new Error("A stored transaction must contain at least one movement.");
        }
        const orderKey = displayOrderKey(record);
        const seen = record.entries.length > 1 ? new Set() : undefined;
        for (const entry of record.entries) {
            const account = entry.account;
            let summary = summaries.get(account);
            if (!summary) {
                summary = {
                    account,
                    displayName: entry.displayName || account,
                    counts: Array(9).fill(0),
                    digitalCents: 0,
                    transactionCount: 0,
                    displayOrderKey: orderKey
                };
                summaries.set(account, summary);
            }
            else if (orderKey < summary.displayOrderKey) {
                summary.displayName = entry.displayName || account;
                summary.displayOrderKey = orderKey;
            }
            if (!Array.isArray(entry.counts) || entry.counts.length !== 9) {
                throw new Error("A stored movement must contain exactly nine denomination counts.");
            }
            for (let index = 0; index < 9; index++) {
                const count = Number(entry.counts[index] ?? 0);
                if (!Number.isSafeInteger(count))
                    throw new Error("A stored denomination count is not a safe integer.");
                summary.counts[index] = (summary.counts[index] ?? 0) + count;
                if (!Number.isSafeInteger(summary.counts[index]))
                    throw new Error("A partition denomination total exceeded the safe integer range.");
            }
            const digitalAmount = Number(entry.digital ?? 0);
            const scaledDigital = digitalAmount * 100;
            const digitalCents = Math.round(scaledDigital);
            if (!Number.isFinite(digitalAmount) || !Number.isSafeInteger(digitalCents) || Math.abs(scaledDigital - digitalCents) > 1e-7) {
                throw new Error("A stored digital amount is not a safe whole-cent value.");
            }
            summary.digitalCents += digitalCents;
            if (!Number.isSafeInteger(summary.digitalCents))
                throw new Error("A partition summary exceeded the safe integer range.");
            seen?.add(account);
        }
        if (record.entries.length === 1) {
            const summary = summaries.get(record.entries[0].account);
            summary.transactionCount++;
            if (!Number.isSafeInteger(summary.transactionCount))
                throw new Error("A partition summary exceeded the safe integer range.");
        }
        else {
            for (const account of seen || []) {
                const summary = summaries.get(account);
                summary.transactionCount++;
                if (!Number.isSafeInteger(summary.transactionCount))
                    throw new Error("A partition summary exceeded the safe integer range.");
            }
        }
    }
    function persistSummaryMap(store, summaries) {
        for (const summary of summaries.values()) {
            store.put({
                account: summary.account,
                displayName: summary.displayName,
                counts: summary.counts,
                digitalCents: summary.digitalCents,
                transactionCount: summary.transactionCount
            });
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
                    displayName: delta.displayName,
                    counts: Array(9).fill(0),
                    digitalCents: 0,
                    transactionCount: 0
                };
                if (!summary.displayName)
                    summary.displayName = delta.displayName;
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
    function migratePartitionRegistry(upgrade) {
        const partitionStore = upgrade.objectStore(PARTITIONS);
        const observed = new Map();
        const cursorRequest = upgrade.objectStore(STORE).openCursor();
        cursorRequest.onerror = () => upgrade.abort();
        cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (cursor) {
                try {
                    const record = cursor.value;
                    for (const entry of record.entries) {
                        const account = String(entry.account ?? "");
                        const displayName = String(entry.displayName ?? account).trim();
                        if (!account || !displayName)
                            throw new Error("A partition migration record has no valid identity.");
                        const current = observed.get(account) || { displayName, hasCash: false, hasDigital: false };
                        if (Array.isArray(entry.counts) && entry.counts.some(count => Number(count ?? 0) !== 0))
                            current.hasCash = true;
                        if (Number(entry.digital ?? 0) !== 0)
                            current.hasDigital = true;
                        observed.set(account, current);
                    }
                    cursor.continue();
                }
                catch {
                    upgrade.abort();
                }
                return;
            }
            const summaryRequest = upgrade.objectStore(ACCOUNT_SUMMARIES).getAll();
            summaryRequest.onerror = () => upgrade.abort();
            summaryRequest.onsuccess = () => {
                try {
                    const displayNames = new Map(summaryRequest.result.map(summary => [summary.account, summary.displayName]));
                    for (const [account, media] of observed) {
                        const type = media.hasCash && media.hasDigital
                            ? "mixed"
                            : media.hasDigital ? "digital" : "physical";
                        partitionStore.put({
                            account,
                            displayName: displayNames.get(account) || media.displayName || account,
                            type,
                            isHidden: false,
                            isRetired: false
                        });
                    }
                }
                catch {
                    upgrade.abort();
                }
            };
        };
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
                if (!upgraded.objectStoreNames.contains(PARTITIONS))
                    upgraded.createObjectStore(PARTITIONS, { keyPath: "account" });
                const oldVersion = event.oldVersion;
                if (oldVersion < 3) {
                    // All three indexes are derived from transaction fields. Drop them
                    // before rewriting rows so cursor.update does not maintain each index
                    // 50,000+ times; rebuild each index once after the migration pass.
                    for (const indexName of ["byDate", "byAccountDate", "byRecent"]) {
                        if (transactions.indexNames.contains(indexName))
                            transactions.deleteIndex(indexName);
                    }
                    const summaryStore = upgrade.objectStore(ACCOUNT_SUMMARIES);
                    summaryStore.clear();
                    const metadataStore = upgrade.objectStore(META);
                    const summaries = new Map();
                    let transactionCount = 0;
                    let hasHistoricalData = false;
                    const migrationBatchSize = 5000;
                    let lastKey;
                    const finishMigration = () => {
                        transactions.createIndex("byDate", "dateKey");
                        transactions.createIndex("byAccountDate", "accountDateKeys", { multiEntry: true });
                        transactions.createIndex("byRecent", "sortKey");
                        persistSummaryMap(summaryStore, summaries);
                        metadataStore.put({ key: "transactionCount", value: transactionCount });
                        metadataStore.put({ key: "accountSummaryVersion", value: 2 });
                        metadataStore.put({ key: "hasHistoricalData", value: hasHistoricalData });
                        migratePartitionRegistry(upgrade);
                    };
                    const migrateBatch = () => {
                        const batchRequest = transactions.getAll(lastKey === undefined ? undefined : IDBKeyRange.lowerBound(lastKey, true), migrationBatchSize);
                        batchRequest.onerror = () => upgrade.abort();
                        batchRequest.onsuccess = () => {
                            const records = batchRequest.result;
                            if (records.length === 0) {
                                finishMigration();
                                return;
                            }
                            try {
                                for (const record of records) {
                                    const dateKey = typeof record.dateKey === "string" ? record.dateKey : resolveDateKey(record.date);
                                    const accountDateKeys = new Set();
                                    for (const entry of record.entries) {
                                        const displayName = String(entry.displayName ?? entry.account ?? "").trim();
                                        const account = WalletDomain.canonicalPartitionKey(displayName);
                                        if (!account)
                                            throw new Error("A historical movement has no valid partition name.");
                                        entry.account = account;
                                        entry.displayName = displayName;
                                        accountDateKeys.add(accountKeyPart(account) + "|" + dateKey);
                                    }
                                    record.dateKey = dateKey;
                                    record.accountDateKeys = [...accountDateKeys];
                                    record.sortKey = typeof record.sortKey === "string" ? record.sortKey : recentKey(record);
                                    transactions.put(record);
                                    addRecordToSummaryMap(summaries, record);
                                    transactionCount++;
                                    hasHistoricalData ||= record.imported === true;
                                }
                                lastKey = records[records.length - 1].id;
                                // The next bounded read is queued after this batch's puts. This
                                // keeps memory bounded and avoids 50,000 cursor event callbacks.
                                migrateBatch();
                            }
                            catch {
                                upgrade.abort();
                            }
                        };
                    };
                    migrateBatch();
                }
                else if (oldVersion < 4) {
                    migratePartitionRegistry(upgrade);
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
    function getAccountSummaries() {
        return new Promise((resolve, reject) => {
            const request = requireDatabase().transaction(ACCOUNT_SUMMARIES, "readonly").objectStore(ACCOUNT_SUMMARIES).getAll();
            request.onsuccess = () => resolve((request.result || []).sort((a, b) => a.displayName.localeCompare(b.displayName) || a.account.localeCompare(b.account)));
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.getAccountSummaries = getAccountSummaries;
    function getPartitions() {
        return new Promise((resolve, reject) => {
            const request = requireDatabase().transaction(PARTITIONS, "readonly").objectStore(PARTITIONS).getAll();
            request.onsuccess = () => {
                const partitions = (request.result || []).map(partition => ({
                    ...partition,
                    isRetired: Boolean(partition.isRetired)
                }));
                resolve(partitions.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.account.localeCompare(b.account)));
            };
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.getPartitions = getPartitions;
    function createPartition(name, type = "physical") {
        if (type !== "physical" && type !== "digital" && type !== "mixed")
            return Promise.reject(new Error("Choose a valid partition type."));
        const validated = WalletDomain.validatePartitionName(name);
        const partition = { ...validated, type, isHidden: false, isRetired: false };
        const tx = requireDatabase().transaction(PARTITIONS, "readwrite");
        const completion = transactionCompletion(tx, "Could not create partition.", "Partition creation was interrupted.");
        tx.objectStore(PARTITIONS).add(partition);
        return completion.then(() => partition);
    }
    WalletStorage.createPartition = createPartition;
    function retirePartition(account) {
        const tx = requireDatabase().transaction([PARTITIONS, ACCOUNT_SUMMARIES], "readwrite");
        const partitions = tx.objectStore(PARTITIONS);
        let retired;
        let failure;
        const completion = new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => { };
            tx.onabort = () => reject(failure || tx.error || new Error("Could not retire partition."));
        });
        const request = partitions.get(account);
        request.onsuccess = () => {
            const current = request.result;
            if (!current) {
                failure = new Error("Partition not found.");
                tx.abort();
                return;
            }
            const summaryRequest = tx.objectStore(ACCOUNT_SUMMARIES).get(account);
            summaryRequest.onsuccess = () => {
                const summary = summaryRequest.result;
                const hasCash = Boolean(summary?.counts.some(count => Number(count) !== 0));
                const hasDigital = Number(summary?.digitalCents ?? 0) !== 0;
                if (hasCash || hasDigital) {
                    failure = new Error("Move the remaining cash and digital balance to zero before retiring this partition.");
                    tx.abort();
                    return;
                }
                current.isRetired = true;
                partitions.put(current);
                retired = { ...current, isRetired: true };
            };
            summaryRequest.onerror = () => tx.abort();
        };
        request.onerror = () => tx.abort();
        return completion.then(() => {
            if (!retired)
                throw new Error("Partition retirement did not complete.");
            return retired;
        });
    }
    WalletStorage.retirePartition = retirePartition;
    function reactivatePartition(account) {
        const tx = requireDatabase().transaction(PARTITIONS, "readwrite");
        const store = tx.objectStore(PARTITIONS);
        let result;
        let failure;
        const completion = new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error("Could not reactivate partition."));
            tx.onabort = () => reject(failure || tx.error || new Error("Partition reactivation was interrupted."));
        });
        const request = store.get(account);
        request.onsuccess = () => {
            const current = request.result;
            if (!current) {
                failure = new Error("Partition not found.");
                tx.abort();
                return;
            }
            current.isRetired = false;
            store.put(current);
            result = { ...current, isRetired: false };
        };
        request.onerror = () => tx.abort();
        return completion.then(() => {
            if (!result)
                throw new Error("Partition reactivation did not complete.");
            return result;
        });
    }
    WalletStorage.reactivatePartition = reactivatePartition;
    function updatePartition(account, changes) {
        const tx = requireDatabase().transaction([PARTITIONS, ACCOUNT_SUMMARIES], "readwrite");
        const partitions = tx.objectStore(PARTITIONS);
        const request = partitions.get(account);
        request.onsuccess = () => {
            const current = request.result;
            if (!current) {
                tx.abort();
                return;
            }
            const nextType = changes.type ?? current.type;
            if (nextType !== "physical" && nextType !== "digital" && nextType !== "mixed") {
                tx.abort();
                return;
            }
            const summaryRequest = tx.objectStore(ACCOUNT_SUMMARIES).get(account);
            summaryRequest.onsuccess = () => {
                const summary = summaryRequest.result;
                const hasCash = Boolean(summary?.counts.some(count => Number(count) !== 0));
                const hasDigital = Number(summary?.digitalCents ?? 0) !== 0;
                if ((nextType === "physical" && hasDigital) || (nextType === "digital" && hasCash)) {
                    tx.abort();
                    return;
                }
                current.type = nextType;
                if (typeof changes.isHidden === "boolean")
                    current.isHidden = changes.isHidden;
                partitions.put(current);
            };
            summaryRequest.onerror = () => tx.abort();
        };
        request.onerror = () => tx.abort();
        const completion = transactionCompletion(tx, "Could not update partition.", "Partition update was interrupted.");
        return completion.then(async () => {
            const result = await new Promise((resolve, reject) => {
                const read = requireDatabase().transaction(PARTITIONS, "readonly").objectStore(PARTITIONS).get(account);
                read.onsuccess = () => resolve(read.result);
                read.onerror = () => reject(read.error);
            });
            if (!result)
                throw new Error("Partition no longer exists.");
            return { ...result, isRetired: Boolean(result.isRetired) };
        });
    }
    WalletStorage.updatePartition = updatePartition;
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
                const accountMatch = (record.entries || []).some(entry => String(entry.displayName || entry.account || "").toLowerCase().includes(needle));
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
    function movementSignaturesByAccount(record) {
        const signatures = new Map();
        for (const entry of record?.entries || []) {
            const account = WalletDomain.canonicalPartitionKey(entry.account);
            const counts = Array.from({ length: 9 }, (_, index) => Number(entry.counts[index] ?? 0));
            const digitalCents = Math.round(Number(entry.digital ?? 0) * 100);
            if (digitalCents === 0 && counts.every(count => count === 0))
                continue;
            const values = signatures.get(account) || [];
            values.push(counts.join(",") + "|" + digitalCents);
            signatures.set(account, values);
        }
        return new Map([...signatures].map(([account, values]) => [account, values.sort().join(";")]));
    }
    function reactivateRetiredPartitionsForMovement(tx, previous, next) {
        const before = movementSignaturesByAccount(previous);
        const after = movementSignaturesByAccount(next);
        const partitions = tx.objectStore(PARTITIONS);
        for (const [account, signature] of after) {
            if (!signature || signature === before.get(account))
                continue;
            const request = partitions.get(account);
            request.onsuccess = () => {
                const partition = request.result;
                if (partition?.isRetired === true) {
                    partition.isRetired = false;
                    partitions.put(partition);
                }
            };
            request.onerror = () => tx.abort();
        }
    }
    function unretirePartitionsWithNonZeroPosition(tx, deltas) {
        const partitions = tx.objectStore(PARTITIONS);
        const summaries = tx.objectStore(ACCOUNT_SUMMARIES);
        for (const [account, delta] of deltas) {
            if (delta.counts.every(count => count === 0) && delta.digitalCents === 0)
                continue;
            const partitionRequest = partitions.get(account);
            partitionRequest.onsuccess = () => {
                const partition = partitionRequest.result;
                if (partition?.isRetired !== true)
                    return;
                const summaryRequest = summaries.get(account);
                summaryRequest.onsuccess = () => {
                    const summary = summaryRequest.result;
                    if (summary?.counts.some(count => Number(count) !== 0) || Number(summary?.digitalCents ?? 0) !== 0) {
                        partition.isRetired = false;
                        partitions.put(partition);
                    }
                };
                summaryRequest.onerror = () => tx.abort();
            };
            partitionRequest.onerror = () => tx.abort();
        }
    }
    function saveTransaction(item) {
        const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META, PARTITIONS], "readwrite");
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
            reactivateRetiredPartitionsForMovement(tx, previous, item);
            unretirePartitionsWithNonZeroPosition(tx, deltas);
            if (!previous)
                adjustTransactionCount(tx, 1);
            updateHasHistoricalData(tx, [item]);
        };
        request.onerror = () => tx.abort();
        return transactionCompletion(tx, "Could not save transaction.", "Saving transaction was interrupted.");
    }
    WalletStorage.saveTransaction = saveTransaction;
    function prepareReconciliationAdjustment(snapshot, countedCounts, countedDigitalCents) {
        if (!snapshot || typeof snapshot !== "object") {
            throw new Error("A reconciliation snapshot is required.");
        }
        const partition = WalletDomain.validatePartitionName(snapshot.displayName || snapshot.account);
        if (partition.account !== WalletDomain.canonicalPartitionKey(snapshot.account)) {
            throw new Error("The reconciliation snapshot has an inconsistent partition identity.");
        }
        if (!["physical", "digital", "mixed"].includes(snapshot.partitionType)) {
            throw new Error("Choose a valid partition type.");
        }
        const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
        if (!Array.isArray(snapshot.counts) || snapshot.counts.length !== denominations.length ||
            !Array.isArray(countedCounts) || countedCounts.length !== denominations.length) {
            throw new Error("A reconciliation must include all nine denomination counts.");
        }
        const beforeCounts = snapshot.counts.map(value => {
            if (!Number.isSafeInteger(value) || value < 0) {
                throw new Error("The recorded denomination snapshot is invalid.");
            }
            return value;
        });
        const afterCounts = countedCounts.map(value => {
            if (!Number.isSafeInteger(value) || value < 0) {
                throw new Error("Counted cash must use non-negative whole numbers.");
            }
            return value;
        });
        if (!Number.isSafeInteger(snapshot.digitalCents) || snapshot.digitalCents < 0 ||
            !Number.isSafeInteger(countedDigitalCents) || countedDigitalCents < 0) {
            throw new Error("Digital reconciliation amounts must be non-negative safe whole cents.");
        }
        const beforeDigitalCents = snapshot.digitalCents;
        const afterDigitalCents = countedDigitalCents;
        if (snapshot.partitionType === "physical" && (beforeDigitalCents !== 0 || afterDigitalCents !== 0)) {
            throw new Error("Physical partitions cannot contain digital balances.");
        }
        if (snapshot.partitionType === "digital" && (beforeCounts.some(Boolean) || afterCounts.some(Boolean))) {
            throw new Error("Digital partitions cannot contain physical cash balances.");
        }
        const totalCents = (counts, digitalCents) => {
            let cash = 0;
            counts.forEach((count, index) => {
                cash += count * denominations[index];
                if (!Number.isSafeInteger(cash)) {
                    throw new Error("The calculated cash total exceeds the safe integer range.");
                }
            });
            const cashCents = cash * 100;
            const total = cashCents + digitalCents;
            if (!Number.isSafeInteger(cashCents) || !Number.isSafeInteger(total)) {
                throw new Error("The reconciliation total exceeds the safe integer range.");
            }
            return total;
        };
        const countDeltas = afterCounts.map((count, index) => count - beforeCounts[index]);
        const digitalDeltaCents = afterDigitalCents - beforeDigitalCents;
        if (countDeltas.some(value => !Number.isSafeInteger(value)) || !Number.isSafeInteger(digitalDeltaCents)) {
            throw new Error("The reconciliation variance exceeds the safe integer range.");
        }
        const varianceTotalCents = totalCents(afterCounts, afterDigitalCents) - totalCents(beforeCounts, beforeDigitalCents);
        if (!Number.isSafeInteger(varianceTotalCents)) {
            throw new Error("The reconciliation variance exceeds the safe integer range.");
        }
        return { account: partition.account, displayName: partition.displayName, partitionType: snapshot.partitionType, beforeCounts, afterCounts, countDeltas, beforeDigitalCents, afterDigitalCents, digitalDeltaCents, varianceTotalCents };
    }

    function applyReconciliation(input) {
        if (!input || typeof input !== "object" ||
            typeof input.operationId !== "string" ||
            !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.operationId)) {
            return Promise.reject(new Error("A valid stable reconciliation operation ID is required."));
        }
        if (typeof input.date !== "string" || !input.date.trim() ||
            typeof input.createdAt !== "string" || !input.createdAt.trim()) {
            return Promise.reject(new Error("A reconciliation date and creation time are required."));
        }
        let adjustment;
        try {
            adjustment = prepareReconciliationAdjustment(input.expected, input.countedCounts, input.countedDigitalCents);
        }
        catch (error) {
            return Promise.reject(error);
        }
        const transactionId = "reconciliation:" + input.operationId;
        const reconciliation = {
            operationId: input.operationId,
            account: adjustment.account,
            displayName: adjustment.displayName,
            partitionType: adjustment.partitionType,
            before: { counts: adjustment.beforeCounts, digitalCents: adjustment.beforeDigitalCents },
            after: { counts: adjustment.afterCounts, digitalCents: adjustment.afterDigitalCents },
            variance: {
                counts: adjustment.countDeltas,
                digitalCents: adjustment.digitalDeltaCents,
                totalCents: adjustment.varianceTotalCents
            }
        };
        const record = {
            id: transactionId,
            date: input.date,
            description: "Balance reconciliation",
            entries: [{
                    account: adjustment.account,
                    displayName: adjustment.displayName,
                    counts: adjustment.countDeltas,
                    digital: adjustment.digitalDeltaCents / 100
                }],
            imported: false,
            createdAt: input.createdAt,
            type: "reconciliation",
            reconciliation
        };
        const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META, PARTITIONS], "readwrite");
        const transactions = tx.objectStore(STORE);
        let failure;
        let result;
        let pending = 3;
        const completion = new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => { };
            tx.onabort = () => reject(failure || tx.error || new Error("Reconciliation was interrupted."));
        });
        let existing;
        let partition;
        let summary;
        const abort = (message) => {
            failure = new Error(message);
            try {
                tx.abort();
            }
            catch { /* the transaction may already have completed */ }
        };
        const ready = () => {
            pending -= 1;
            if (pending !== 0)
                return;
            if (existing) {
                const prior = existing;
                if (prior.type !== "reconciliation" ||
                    JSON.stringify(prior.reconciliation) !== JSON.stringify(reconciliation) ||
                    prior.date !== input.date) {
                    abort("This reconciliation operation ID was already used with a different payload.");
                    return;
                }
                result = { status: "already_applied", transactionId };
                return;
            }
            if (!partition || partition.isRetired || partition.type !== adjustment.partitionType ||
                partition.displayName !== adjustment.displayName) {
                abort("The selected partition changed or is no longer available; recount before confirming.");
                return;
            }
            const currentCounts = summary?.counts ?? Array(9).fill(0);
            const currentDigitalCents = summary?.digitalCents ?? 0;
            if (!Array.isArray(currentCounts) || currentCounts.length !== 9 ||
                currentCounts.some((value, index) => !Number.isSafeInteger(value) || value !== adjustment.beforeCounts[index]) ||
                !Number.isSafeInteger(currentDigitalCents) || currentDigitalCents !== adjustment.beforeDigitalCents) {
                abort("The recorded balance changed after this count was prepared; recount before confirming.");
                return;
            }
            const deltas = new Map();
            try {
                addRecordDelta(deltas, record, 1);
            }
            catch (error) {
                abort(error instanceof Error ? error.message : "The reconciliation adjustment is invalid.");
                return;
            }
            const write = transactions.add(withIndexes(record));
            write.onerror = () => abort("The reconciliation ledger entry could not be written.");
            writeSummaryDeltas(tx, deltas);
            adjustTransactionCount(tx, 1);
            updateHasHistoricalData(tx, [record]);
            result = { status: "applied", transactionId };
        };
        const existingRequest = transactions.get(transactionId);
        existingRequest.onsuccess = () => { existing = existingRequest.result; ready(); };
        existingRequest.onerror = () => abort("Could not check whether this reconciliation was already applied.");
        const partitionRequest = tx.objectStore(PARTITIONS).get(adjustment.account);
        partitionRequest.onsuccess = () => { partition = partitionRequest.result; ready(); };
        partitionRequest.onerror = () => abort("Could not read the selected partition.");
        const summaryRequest = tx.objectStore(ACCOUNT_SUMMARIES).get(adjustment.account);
        summaryRequest.onsuccess = () => { summary = summaryRequest.result; ready(); };
        summaryRequest.onerror = () => abort("Could not read the recorded partition balance.");
        return completion.then(() => {
            if (!result)
                throw new Error("The reconciliation did not produce a completed result.");
            return result;
        });
    }
    WalletStorage.applyReconciliation = applyReconciliation;
    function restoreDeletedTransaction(item) {
        const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META, PARTITIONS], "readwrite");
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
            reactivateRetiredPartitionsForMovement(tx, undefined, item);
            unretirePartitionsWithNonZeroPosition(tx, deltas);
            adjustTransactionCount(tx, 1);
            updateHasHistoricalData(tx, [item]);
        };
        request.onerror = () => tx.abort();
        return transactionCompletion(tx, "Could not restore transaction.", "Undo was interrupted.");
    }
    WalletStorage.restoreDeletedTransaction = restoreDeletedTransaction;
    function deleteTransaction(id) {
        const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META, PARTITIONS], "readwrite");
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
            unretirePartitionsWithNonZeroPosition(tx, deltas);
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
                persistSummaryMap(summaryStore, summaries);
                metadataStore.put({ key: "transactionCount", value: transactionCount });
                metadataStore.put({ key: "accountSummaryVersion", value: 2 });
                metadataStore.put({ key: "hasHistoricalData", value: hasHistoricalData });
                return;
            }
            try {
                const record = cursor.value;
                const entries = record.entries.map(entry => normalizeStoredMovement(entry));
                const normalized = { ...record, entries };
                cursor.update(withIndexes(normalized));
                addRecordToSummaryMap(summaries, normalized);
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
