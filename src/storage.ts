namespace WalletStorage {
  const DB_NAME = "wallet-money-tracker";
  const DB_VERSION = 1;
  const STORE = "transactions";
  const META = "metadata";

  let database: IDBDatabase | undefined;

  function requireDatabase(): IDBDatabase {
    if (!database) throw new Error("Database is not open.");
    return database;
  }

  function objectStore(name: string, mode: IDBTransactionMode = "readonly"): IDBObjectStore {
    return requireDatabase().transaction(name, mode).objectStore(name);
  }

  function transactionCompletion(tx: IDBTransaction, failedMessage: string, abortedMessage: string): Promise<void> {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error(failedMessage));
      tx.onabort = () => reject(tx.error || new Error(abortedMessage));
    });
  }

  export function openDatabase(): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const upgraded = request.result;
        if (!upgraded.objectStoreNames.contains(STORE)) upgraded.createObjectStore(STORE, { keyPath: "id" });
        if (!upgraded.objectStoreNames.contains(META)) upgraded.createObjectStore(META, { keyPath: "key" });
      };
      request.onsuccess = () => {
        database = request.result;
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
  }

  export function getMeta<T = unknown>(key: string): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const request = objectStore(META).get(key);
      request.onsuccess = () => resolve(request.result?.value as T | undefined);
      request.onerror = () => reject(request.error);
    });
  }

  export function setMeta(key: string, value: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = objectStore(META, "readwrite").put({ key, value });
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  export function getAllTransactions<T extends { id: string }>(): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const request = objectStore(STORE).getAll() as IDBRequest<T[]>;
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  }

  export function saveTransaction<T extends { id: string }>(item: T): Promise<void> {
    const tx = requireDatabase().transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(item);
    return transactionCompletion(tx, "Could not save transaction.", "Saving transaction was interrupted.");
  }

  export function commitLegacyImport<T extends { id: string }>(
    items: readonly T[],
    metadata: { importedAt: string; count: number; source: string }
  ): Promise<void> {
    const tx = requireDatabase().transaction([STORE, META], "readwrite");
    const store = tx.objectStore(STORE);
    items.forEach(item => store.add(item));
    tx.objectStore(META).put({ key: "legacyImportComplete", value: metadata });
    return transactionCompletion(tx, "Historical import failed.", "Import was interrupted.");
  }

  export function commitBackupRestore<T extends { id: string }>(
    items: readonly T[],
    importComplete: unknown,
    hasHistoricalData: boolean,
    restoredCount: number
  ): Promise<void> {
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

  export function restoreDeletedTransaction<T extends { id: string }>(item: T): Promise<void> {
    const tx = requireDatabase().transaction(STORE, "readwrite");
    tx.objectStore(STORE).add(item);
    return transactionCompletion(tx, "Could not restore transaction.", "Undo was interrupted.");
  }

  export function deleteTransaction(id: string): Promise<void> {
    const tx = requireDatabase().transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    return transactionCompletion(tx, "Could not delete transaction.", "Deleting transaction was interrupted.");
  }
}

declare const module: { exports: unknown } | undefined;
if (typeof module !== "undefined" && module.exports) module.exports = WalletStorage;
