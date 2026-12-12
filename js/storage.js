"use strict";
var WalletStorage;
(function (WalletStorage) {
    const DB_NAME = "wallet-money-tracker";
    const DB_VERSION = 1;
    const STORE = "transactions";
    const META = "metadata";
    let database;
    function requireDatabase() {
        if (!database)
            throw new Error("Database is not open.");
        return database;
    }
    function objectStore(name, mode = "readonly") {
        return requireDatabase().transaction(name, mode).objectStore(name);
    }
    function transactionCompletion(tx, failedMessage, abortedMessage) {
        return new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error(failedMessage));
            tx.onabort = () => reject(tx.error || new Error(abortedMessage));
        });
    }
    function openDatabase() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            request.onupgradeneeded = () => {
                const upgraded = request.result;
                if (!upgraded.objectStoreNames.contains(STORE))
                    upgraded.createObjectStore(STORE, { keyPath: "id" });
                if (!upgraded.objectStoreNames.contains(META))
                    upgraded.createObjectStore(META, { keyPath: "key" });
            };
            request.onsuccess = () => {
                database = request.result;
                resolve();
            };
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.openDatabase = openDatabase;
    function getMeta(key) {
        return new Promise((resolve, reject) => {
            const request = objectStore(META).get(key);
            request.onsuccess = () => resolve(request.result?.value);
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.getMeta = getMeta;
    function setMeta(key, value) {
        return new Promise((resolve, reject) => {
            const request = objectStore(META, "readwrite").put({ key, value });
            request.onsuccess = () => resolve();
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.setMeta = setMeta;
    function getAllTransactions() {
        return new Promise((resolve, reject) => {
            const request = objectStore(STORE).getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    }
    WalletStorage.getAllTransactions = getAllTransactions;
    function saveTransaction(item) {
        const tx = requireDatabase().transaction(STORE, "readwrite");
        tx.objectStore(STORE).put(item);
        return transactionCompletion(tx, "Could not save transaction.", "Saving transaction was interrupted.");
    }
    WalletStorage.saveTransaction = saveTransaction;
    function commitLegacyImport(items, metadata) {
        const tx = requireDatabase().transaction([STORE, META], "readwrite");
        const store = tx.objectStore(STORE);
        items.forEach(item => store.add(item));
        tx.objectStore(META).put({ key: "legacyImportComplete", value: metadata });
        return transactionCompletion(tx, "Historical import failed.", "Import was interrupted.");
    }
    WalletStorage.commitLegacyImport = commitLegacyImport;
    function commitBackupRestore(items, importComplete, hasHistoricalData, restoredCount) {
        const tx = requireDatabase().transaction([STORE, META], "readwrite");
        const store = tx.objectStore(STORE);
        items.forEach(item => store.add(item));
        if (importComplete || hasHistoricalData) {
            tx.objectStore(META).put({
                key: "legacyImportComplete",
                value: importComplete || { restoredAt: new Date().toISOString(), count: restoredCount, source: "JSON backup restore" }
            });
        }
        return transactionCompletion(tx, "Restore transaction failed.", "Restore was interrupted.");
    }
    WalletStorage.commitBackupRestore = commitBackupRestore;
    function restoreDeletedTransaction(item) {
        const tx = requireDatabase().transaction(STORE, "readwrite");
        tx.objectStore(STORE).add(item);
        return transactionCompletion(tx, "Could not restore transaction.", "Undo was interrupted.");
    }
    WalletStorage.restoreDeletedTransaction = restoreDeletedTransaction;
    function deleteTransaction(id) {
        const tx = requireDatabase().transaction(STORE, "readwrite");
        tx.objectStore(STORE).delete(id);
        return transactionCompletion(tx, "Could not delete transaction.", "Deleting transaction was interrupted.");
    }
    WalletStorage.deleteTransaction = deleteTransaction;
})(WalletStorage || (WalletStorage = {}));
if (typeof module !== "undefined" && module.exports)
    module.exports = WalletStorage;
