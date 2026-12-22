/// <reference path="../types/reconciliation-controller.d.ts" />
namespace WalletStorage {
  interface StoredMovement {
    /** Canonical internal partition identity; never display this directly. */
    account: string;
    displayName?: string;
    counts: readonly number[];
    digital: number;
  }

  interface StoredTransaction {
    id: string;
    date: string;
    description: string;
    entries: StoredMovement[];
    imported?: boolean;
    sourceRow?: number;
    createdAt?: string;
    [key: string]: unknown;
  }

  export interface AccountSummary {
    /** Canonical identity and IndexedDB keyPath value. */
    account: string;
    displayName: string;
    counts: number[];
    digitalCents: number;
    transactionCount: number;
  }

  interface SummaryDelta {
    displayName: string;
    counts: number[];
    digitalCents: number;
    transactionCount: number;
  }

  interface SummaryAccumulator extends AccountSummary {
    displayOrderKey: string;
  }

  type DateKeyResolver = (value: unknown) => string;

  const DB_NAME = "wallet-money-tracker";
  const DB_VERSION = 6;
  const STORE = "transactions";
  const META = "metadata";
  const ACCOUNT_SUMMARIES = "accountSummaries";
  const PARTITIONS = "partitions";

  let database: IDBDatabase | undefined;

  export interface PersistenceStatus {
    supported: boolean;
    persisted: boolean;
  }

  export async function requestPersistentStorage(
    storageManager: Pick<StorageManager, "persist" | "persisted"> | undefined =
      typeof navigator === "undefined" ? undefined : navigator.storage
  ): Promise<PersistenceStatus> {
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
    } catch {
      return { supported: true, persisted: false };
    }
  }
  let resolveDateKey: DateKeyResolver = value => String(value ?? "");

  function requireDatabase(): IDBDatabase {
    if (!database) throw new Error("Database is not open.");
    return database;
  }

  function transactionCompletion(tx: IDBTransaction, failedMessage: string, abortedMessage: string): Promise<void> {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error(failedMessage));
      tx.onabort = () => reject(tx.error || new Error(abortedMessage));
    });
  }

  function accountKeyPart(account: string): string {
    let encoded = "";
    for (let index = 0; index < account.length; index++) {
      encoded += account.charCodeAt(index).toString(16).padStart(4, "0");
    }
    return encoded;
  }

  function recentKey(record: StoredTransaction): string {
    if (record.imported) return "0|" + String(record.sourceRow || 0).padStart(16, "0");
    return "1|" + String(record.createdAt || "");
  }

  function normalizeStoredMovement(entry: StoredMovement): StoredMovement {
    const displayName = String(entry.displayName ?? entry.account ?? "").trim();
    const account = WalletDomain.canonicalPartitionKey(displayName);
    if (!account) throw new Error("A stored movement is missing its partition name.");
    if (entry.displayName && WalletDomain.canonicalPartitionKey(String(entry.account ?? "")) !== account) {
      throw new Error("A stored movement has an inconsistent partition identity.");
    }
    return { ...entry, account, displayName };
  }

  function withIndexes<T extends StoredTransaction>(record: T, entriesAreNormalized = false, preserveDateAndSortKeys = false): T & {
    dateKey: string;
    accountDateKeys: string[];
    sortKey: string;
  } {
    const dateKey = preserveDateAndSortKeys && typeof record.dateKey === "string"
      ? record.dateKey
      : resolveDateKey(record.date);
    const entries = entriesAreNormalized ? record.entries : record.entries.map(normalizeStoredMovement);
    const indexedRecord = { ...record, entries };
    const accountDateKeys: string[] = [];
    for (const entry of entries) {
      const key = accountKeyPart(entry.account) + "|" + dateKey;
      if (!accountDateKeys.includes(key)) accountDateKeys.push(key);
    }
    return {
      ...indexedRecord,
      dateKey,
      accountDateKeys,
      sortKey: preserveDateAndSortKeys && typeof record.sortKey === "string" ? record.sortKey : recentKey(record)
    };
  }

  function addRecordDelta(deltas: Map<string, SummaryDelta>, record: StoredTransaction, direction: number): void {
    if (!Array.isArray(record.entries) || record.entries.length === 0) {
      throw new Error("A stored transaction must contain at least one movement.");
    }
    const seen = new Set<string>();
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
        if (!Number.isSafeInteger(count)) throw new Error("A stored denomination count is not a safe integer.");
        delta.counts[index] = (delta.counts[index] ?? 0) + direction * count;
        if (!Number.isSafeInteger(delta.counts[index])) throw new Error("A partition denomination total exceeded the safe integer range.");
      }
      const digitalAmount = Number(entry.digital ?? 0);
      const scaledDigital = digitalAmount * 100;
      const digitalCents = Math.round(scaledDigital);
      if (!Number.isFinite(digitalAmount) || !Number.isSafeInteger(digitalCents) || Math.abs(scaledDigital - digitalCents) > 1e-7) {
        throw new Error("A stored digital amount is not a safe whole-cent value.");
      }
      delta.digitalCents += direction * digitalCents;
      if (!Number.isSafeInteger(delta.digitalCents)) throw new Error("A partition digital total exceeded the safe integer range.");
      seen?.add(account);
    }
    for (const account of seen) {
      const delta = deltas.get(account)!;
      delta.transactionCount += direction;
    }
  }

  function displayOrderKey(record: StoredTransaction): string {
    return record.imported
      ? "0|" + String(record.sourceRow || 0).padStart(16, "0") + "|" + record.id
      : "1|" + String(record.createdAt || "") + "|" + record.id;
  }

  function addRecordToSummaryMap(summaries: Map<string, SummaryAccumulator>, record: StoredTransaction): void {
    if (!Array.isArray(record.entries) || record.entries.length === 0) {
      throw new Error("A stored transaction must contain at least one movement.");
    }
    const orderKey = displayOrderKey(record);
    const seen = record.entries.length > 1 ? new Set<string>() : undefined;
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
      } else if (orderKey < summary.displayOrderKey) {
        summary.displayName = entry.displayName || account;
        summary.displayOrderKey = orderKey;
      }
      if (!Array.isArray(entry.counts) || entry.counts.length !== 9) {
        throw new Error("A stored movement must contain exactly nine denomination counts.");
      }
      for (let index = 0; index < 9; index++) {
        const count = Number(entry.counts[index] ?? 0);
        if (!Number.isSafeInteger(count)) throw new Error("A stored denomination count is not a safe integer.");
        summary.counts[index] = (summary.counts[index] ?? 0) + count;
        if (!Number.isSafeInteger(summary.counts[index])) throw new Error("A partition denomination total exceeded the safe integer range.");
      }
      const digitalAmount = Number(entry.digital ?? 0);
      const scaledDigital = digitalAmount * 100;
      const digitalCents = Math.round(scaledDigital);
      if (!Number.isFinite(digitalAmount) || !Number.isSafeInteger(digitalCents) || Math.abs(scaledDigital - digitalCents) > 1e-7) {
        throw new Error("A stored digital amount is not a safe whole-cent value.");
      }
      summary.digitalCents += digitalCents;
      if (!Number.isSafeInteger(summary.digitalCents)) throw new Error("A partition summary exceeded the safe integer range.");
      seen?.add(account);
    }
    if (record.entries.length === 1) {
      const summary = summaries.get(record.entries[0]!.account)!;
      summary.transactionCount++;
      if (!Number.isSafeInteger(summary.transactionCount)) throw new Error("A partition summary exceeded the safe integer range.");
    } else {
      for (const account of seen || []) {
        const summary = summaries.get(account)!;
        summary.transactionCount++;
        if (!Number.isSafeInteger(summary.transactionCount)) throw new Error("A partition summary exceeded the safe integer range.");
      }
    }
  }

  function persistSummaryMap(store: IDBObjectStore, summaries: Map<string, SummaryAccumulator>): void {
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

  function writeSummaryDeltas(tx: IDBTransaction, deltas: Map<string, SummaryDelta>): void {
    const store = tx.objectStore(ACCOUNT_SUMMARIES);
    for (const [account, delta] of deltas) {
      const request = store.get(account);
      request.onsuccess = () => {
        const current = request.result as AccountSummary | undefined;
        const summary: AccountSummary = current || {
          account,
          displayName: delta.displayName,
          counts: Array(9).fill(0),
          digitalCents: 0,
          transactionCount: 0
        };
        if (!summary.displayName) summary.displayName = delta.displayName;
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
        if (summary.transactionCount === 0) store.delete(account);
        else store.put(summary);
      };
      request.onerror = () => tx.abort();
    }
  }

  function adjustTransactionCount(tx: IDBTransaction, difference: number): void {
    if (!difference) return;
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

  function updateHasHistoricalData(tx: IDBTransaction, items: readonly StoredTransaction[]): void {
    if (!items.some(item => item.imported)) return;
    tx.objectStore(META).put({ key: "hasHistoricalData", value: true });
  }

  function cursorRows<T>(
    store: IDBObjectStore,
    indexName: string,
    range: IDBKeyRange | null,
    direction: IDBCursorDirection,
    limit: number
  ): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const rows: T[] = [];
      const request = store.index(indexName).openCursor(range, direction);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || rows.length >= limit) {
          resolve(rows);
          return;
        }
        rows.push(cursor.value as T);
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    });
  }


  export type PartitionType = "physical" | "digital" | "mixed";
  export interface PartitionGoalConfig {
    targetCents: number;
    targetDate: string;
    schedule: { frequency: "none" | "daily" | "weekly" | "monthly"; weekday?: number; monthDay?: number };
    preferredCents: number;
    reminderTime: string;
    createdDate: string;
    paused: boolean;
  }

  export interface PartitionRecord {
    account: string;
    displayName: string;
    type: PartitionType;
    isHidden: boolean;
    isRetired: boolean;
    goal?: PartitionGoalConfig;
  }

  function migratePartitionRegistry(upgrade: IDBTransaction): void {
    const partitionStore = upgrade.objectStore(PARTITIONS);
    const observed = new Map<string, { displayName: string; hasCash: boolean; hasDigital: boolean }>();
    const cursorRequest = upgrade.objectStore(STORE).openCursor();
    cursorRequest.onerror = () => upgrade.abort();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (cursor) {
        try {
          const record = cursor.value as StoredTransaction;
          for (const entry of record.entries) {
            const account = String(entry.account ?? "");
            const displayName = String(entry.displayName ?? account).trim();
            if (!account || !displayName) throw new Error("A partition migration record has no valid identity.");
            const current = observed.get(account) || { displayName, hasCash: false, hasDigital: false };
            if (Array.isArray(entry.counts) && entry.counts.some(count => Number(count ?? 0) !== 0)) current.hasCash = true;
            if (Number(entry.digital ?? 0) !== 0) current.hasDigital = true;
            observed.set(account, current);
          }
          cursor.continue();
        } catch {
          upgrade.abort();
        }
        return;
      }
      const summaryRequest = upgrade.objectStore(ACCOUNT_SUMMARIES).getAll() as IDBRequest<AccountSummary[]>;
      summaryRequest.onerror = () => upgrade.abort();
      summaryRequest.onsuccess = () => {
        try {
          const displayNames = new Map(summaryRequest.result.map(summary => [summary.account, summary.displayName]));
          for (const [account, media] of observed) {
            const type: PartitionType = media.hasCash && media.hasDigital
              ? "mixed"
              : media.hasDigital ? "digital" : "physical";
            partitionStore.put({
              account,
              displayName: displayNames.get(account) || media.displayName || account,
              type,
              isHidden: false,
              isRetired: false
            } satisfies PartitionRecord);
          }
        } catch {
          upgrade.abort();
        }
      };
    };
  }

  function migrateGoalOwnership(upgrade: IDBTransaction): void {
    const metadata = upgrade.objectStore(META);
    const partitions = upgrade.objectStore(PARTITIONS);
    const transactions = upgrade.objectStore(STORE);
    if (transactions.indexNames.contains("byGoal")) transactions.deleteIndex("byGoal");
    const goalsRequest = metadata.get("savingsGoals");
    goalsRequest.onerror = () => upgrade.abort();
    goalsRequest.onsuccess = () => {
      if (goalsRequest.result && !Array.isArray(goalsRequest.result.value)) { upgrade.abort(); return; }
      const legacyGoals = Array.isArray(goalsRequest.result?.value) ? goalsRequest.result.value as Array<Record<string, unknown>> : [];
      const migratedAccounts = new Set<string>();
      try {
        for (const legacy of legacyGoals) {
          const account = WalletDomain.canonicalPartitionKey(legacy.savingsPartition);
          const targetCents = Number(legacy.targetCents);
          const targetDate = String(legacy.targetDate || "");
          const createdDate = String(legacy.createdDate || "");
          const schedule = legacy.schedule as PartitionGoalConfig["schedule"] | undefined;
          const preferredCents = Number(legacy.preferredCents || 0);
          const reminderTime = String(legacy.reminderTime || "09:00");
          if (!account || migratedAccounts.has(account) || !Number.isSafeInteger(targetCents) || targetCents <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate) || !/^\d{4}-\d{2}-\d{2}$/.test(createdDate) || targetDate < createdDate || !schedule ||
              !["none", "daily", "weekly", "monthly"].includes(schedule.frequency) ||
              (schedule.frequency === "weekly" && (!Number.isInteger(schedule.weekday) || schedule.weekday! < 0 || schedule.weekday! > 6)) ||
              (schedule.frequency === "monthly" && (!Number.isInteger(schedule.monthDay) || schedule.monthDay! < 1 || schedule.monthDay! > 31)) ||
              !Number.isSafeInteger(preferredCents) || preferredCents < 0 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(reminderTime)) {
            throw new Error("A saved goal cannot be migrated safely.");
          }
          migratedAccounts.add(account);
          const request = partitions.get(account);
          request.onerror = () => upgrade.abort();
          request.onsuccess = () => {
            const partition = request.result as PartitionRecord | undefined;
            if (!partition || partition.goal) { upgrade.abort(); return; }
            partition.goal = { targetCents, targetDate, createdDate, schedule, preferredCents, reminderTime, paused: legacy.paused === true };
            partitions.put(partition);
          };
        }
        const cursorRequest = transactions.openCursor();
        cursorRequest.onerror = () => upgrade.abort();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) {
            if (Array.isArray(goalsRequest.result?.value)) metadata.delete("savingsGoals");
            metadata.put({ key: "goalPartitionMigrationVersion", value: 1 });
            return;
          }
          const record = cursor.value as StoredTransaction & Record<string, unknown>;
          let changed = false;
          for (const key of ["goalId", "goalOccurrenceKeys", "goalContributionAmountCents"]) {
            if (Object.prototype.hasOwnProperty.call(record, key)) { delete record[key]; changed = true; }
          }
          if (changed) cursor.update(record);
          cursor.continue();
        };
      } catch {
        upgrade.abort();
      }
    };
  }

  export function openDatabase(dateKeyResolver: DateKeyResolver = value => String(value ?? "")): Promise<void> {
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
        if (!upgraded.objectStoreNames.contains(META)) upgraded.createObjectStore(META, { keyPath: "key" });
        if (!upgraded.objectStoreNames.contains(ACCOUNT_SUMMARIES)) upgraded.createObjectStore(ACCOUNT_SUMMARIES, { keyPath: "account" });
        if (!upgraded.objectStoreNames.contains(PARTITIONS)) upgraded.createObjectStore(PARTITIONS, { keyPath: "account" });

        const oldVersion = (event as IDBVersionChangeEvent).oldVersion;
        if (oldVersion < 3) {
          // All three indexes are derived from transaction fields. Drop them
          // before rewriting rows so cursor.update does not maintain each index
          // 50,000+ times; rebuild each index once after the migration pass.
          for (const indexName of ["byDate", "byAccountDate", "byRecent"]) {
            if (transactions.indexNames.contains(indexName)) transactions.deleteIndex(indexName);
          }
          const summaryStore = upgrade.objectStore(ACCOUNT_SUMMARIES);
          summaryStore.clear();
          const metadataStore = upgrade.objectStore(META);
          const summaries = new Map<string, SummaryAccumulator>();
          let transactionCount = 0;
          let hasHistoricalData = false;
          const migrationBatchSize = 5000;
          let lastKey: string | undefined;
          const finishMigration = (): void => {
            transactions.createIndex("byDate", "dateKey");
            transactions.createIndex("byAccountDate", "accountDateKeys", { multiEntry: true });
            transactions.createIndex("byRecent", "sortKey");
            persistSummaryMap(summaryStore, summaries);
            metadataStore.put({ key: "transactionCount", value: transactionCount });
            metadataStore.put({ key: "accountSummaryVersion", value: 2 });
            metadataStore.put({ key: "hasHistoricalData", value: hasHistoricalData });
            migratePartitionRegistry(upgrade);
          };
          const migrateBatch = (): void => {
            const batchRequest = transactions.getAll(
              lastKey === undefined ? undefined : IDBKeyRange.lowerBound(lastKey, true),
              migrationBatchSize
            );
            batchRequest.onerror = () => upgrade.abort();
            batchRequest.onsuccess = () => {
              const records = batchRequest.result as StoredTransaction[];
              if (records.length === 0) {
                finishMigration();
                return;
              }
              try {
                for (const record of records) {
                  const dateKey = typeof record.dateKey === "string" ? record.dateKey : resolveDateKey(record.date);
                  const accountDateKeys = new Set<string>();
                  for (const entry of record.entries) {
                    const displayName = String(entry.displayName ?? entry.account ?? "").trim();
                    const account = WalletDomain.canonicalPartitionKey(displayName);
                    if (!account) throw new Error("A historical movement has no valid partition name.");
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
                lastKey = records[records.length - 1]!.id;
                // The next bounded read is queued after this batch's puts. This
                // keeps memory bounded and avoids 50,000 cursor event callbacks.
                migrateBatch();
              } catch {
                upgrade.abort();
              }
            };
          };
          migrateBatch();
        } else if (oldVersion < 4) {
          migratePartitionRegistry(upgrade);
        }
        if (oldVersion < 6) migrateGoalOwnership(upgrade);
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

  export function getMeta<T = unknown>(key: string): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const request = requireDatabase().transaction(META, "readonly").objectStore(META).get(key);
      request.onsuccess = () => resolve(request.result?.value as T | undefined);
      request.onerror = () => reject(request.error);
    });
  }

  export function setMeta(key: string, value: unknown): Promise<void> {
    const tx = requireDatabase().transaction(META, "readwrite");
    tx.objectStore(META).put({ key, value });
    return transactionCompletion(tx, "Could not save local metadata.", "Saving local metadata was interrupted.");
  }

  export function getAllTransactions<T extends { id: string }>(): Promise<T[]> {
    return new Promise((resolve, reject) => {
      const request = requireDatabase().transaction(STORE, "readonly").objectStore(STORE).getAll() as IDBRequest<T[]>;
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  }

  export function getTransaction<T extends { id: string }>(id: string): Promise<T | undefined> {
    return new Promise((resolve, reject) => {
      const request = requireDatabase().transaction(STORE, "readonly").objectStore(STORE).get(id) as IDBRequest<T | undefined>;
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  export function getAccountSummaries(): Promise<AccountSummary[]> {
    return new Promise((resolve, reject) => {
      const request = requireDatabase().transaction(ACCOUNT_SUMMARIES, "readonly").objectStore(ACCOUNT_SUMMARIES).getAll() as IDBRequest<AccountSummary[]>;
      request.onsuccess = () => resolve((request.result || []).sort((a, b) => a.displayName.localeCompare(b.displayName) || a.account.localeCompare(b.account)));
      request.onerror = () => reject(request.error);
    });
  }


  export function getPartitions(): Promise<PartitionRecord[]> {
    return new Promise((resolve, reject) => {
      const request = requireDatabase().transaction(PARTITIONS, "readonly").objectStore(PARTITIONS).getAll() as IDBRequest<PartitionRecord[]>;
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

  export function createPartition(name: unknown, type: PartitionType = "physical"): Promise<PartitionRecord> {
    if (type !== "physical" && type !== "digital" && type !== "mixed") return Promise.reject(new Error("Choose a valid partition type."));
    const validated = WalletDomain.validatePartitionName(name);
    const partition: PartitionRecord = { ...validated, type, isHidden: false, isRetired: false };
    const tx = requireDatabase().transaction(PARTITIONS, "readwrite");
    const completion = transactionCompletion(tx, "Could not create partition.", "Partition creation was interrupted.");
    tx.objectStore(PARTITIONS).add(partition);
    return completion.then(() => partition);
  }

  export function setPartitionGoal(account: string, goal: PartitionGoalConfig | null): Promise<PartitionRecord> {
    const tx = requireDatabase().transaction(PARTITIONS, "readwrite");
    const store = tx.objectStore(PARTITIONS);
    let result: PartitionRecord | undefined;
    const request = store.get(account);
    request.onsuccess = () => {
      const current = request.result as PartitionRecord | undefined;
      if (!current || (current.isRetired && goal)) { tx.abort(); return; }
      if (goal && (!Number.isSafeInteger(goal.targetCents) || goal.targetCents <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(goal.targetDate) || !/^\d{4}-\d{2}-\d{2}$/.test(goal.createdDate) || goal.targetDate < goal.createdDate || !goal.schedule || !["none", "daily", "weekly", "monthly"].includes(goal.schedule.frequency) || !Number.isSafeInteger(goal.preferredCents) || goal.preferredCents < 0 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(goal.reminderTime))) { tx.abort(); return; }
      if (goal) current.goal = { ...goal, schedule: { ...goal.schedule } };
      else delete current.goal;
      store.put(current);
      result = current;
    };
    request.onerror = () => tx.abort();
    return transactionCompletion(tx, "Could not update the partition goal.", "Updating the partition goal was interrupted.").then(() => {
      if (!result) throw new Error("Partition goal update did not complete.");
      return result;
    });
  }

  export function retirePartition(account: string): Promise<PartitionRecord> {
    const tx = requireDatabase().transaction([PARTITIONS, ACCOUNT_SUMMARIES], "readwrite");
    const partitions = tx.objectStore(PARTITIONS);
    let retired: PartitionRecord | undefined;
    let failure: Error | undefined;
    const completion = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => {};
      tx.onabort = () => reject(failure || tx.error || new Error("Could not retire partition."));
    });
    const request = partitions.get(account);
    request.onsuccess = () => {
      const current = request.result as PartitionRecord | undefined;
      if (!current) {
        failure = new Error("Partition not found.");
        tx.abort();
        return;
      }
      const summaryRequest = tx.objectStore(ACCOUNT_SUMMARIES).get(account);
      summaryRequest.onsuccess = () => {
        const summary = summaryRequest.result as AccountSummary | undefined;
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
      if (!retired) throw new Error("Partition retirement did not complete.");
      return retired;
    });
  }

  export function reactivatePartition(account: string): Promise<PartitionRecord> {
    const tx = requireDatabase().transaction(PARTITIONS, "readwrite");
    const store = tx.objectStore(PARTITIONS);
    let result: PartitionRecord | undefined;
    let failure: Error | undefined;
    const completion = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Could not reactivate partition."));
      tx.onabort = () => reject(failure || tx.error || new Error("Partition reactivation was interrupted."));
    });
    const request = store.get(account);
    request.onsuccess = () => {
      const current = request.result as PartitionRecord | undefined;
      if (!current) { failure = new Error("Partition not found."); tx.abort(); return; }
      current.isRetired = false;
      store.put(current);
      result = { ...current, isRetired: false };
    };
    request.onerror = () => tx.abort();
    return completion.then(() => {
      if (!result) throw new Error("Partition reactivation did not complete.");
      return result;
    });
  }

  export function updatePartition(account: string, changes: { type?: PartitionType; isHidden?: boolean }): Promise<PartitionRecord> {
    const tx = requireDatabase().transaction([PARTITIONS, ACCOUNT_SUMMARIES], "readwrite");
    const partitions = tx.objectStore(PARTITIONS);
    const request = partitions.get(account);
    request.onsuccess = () => {
      const current = request.result as PartitionRecord | undefined;
      if (!current) { tx.abort(); return; }
      const nextType = changes.type ?? current.type;
      if (nextType !== "physical" && nextType !== "digital" && nextType !== "mixed") { tx.abort(); return; }
      const summaryRequest = tx.objectStore(ACCOUNT_SUMMARIES).get(account);
      summaryRequest.onsuccess = () => {
        const summary = summaryRequest.result as AccountSummary | undefined;
        const hasCash = Boolean(summary?.counts.some(count => Number(count) !== 0));
        const hasDigital = Number(summary?.digitalCents ?? 0) !== 0;
        if ((nextType === "physical" && hasDigital) || (nextType === "digital" && hasCash)) { tx.abort(); return; }
        current.type = nextType;
        if (typeof changes.isHidden === "boolean") current.isHidden = changes.isHidden;
        partitions.put(current);
      };
      summaryRequest.onerror = () => tx.abort();
    };
    request.onerror = () => tx.abort();
    const completion = transactionCompletion(tx, "Could not update partition.", "Partition update was interrupted.");
    return completion.then(async () => {
      const result = await new Promise<PartitionRecord | undefined>((resolve, reject) => {
        const read = requireDatabase().transaction(PARTITIONS, "readonly").objectStore(PARTITIONS).get(account) as IDBRequest<PartitionRecord | undefined>;
        read.onsuccess = () => resolve(read.result);
        read.onerror = () => reject(read.error);
      });
      if (!result) throw new Error("Partition no longer exists.");
      return { ...result, isRetired: Boolean(result.isRetired) };
    });
  }

  export async function getTransactionCount(): Promise<number> {
    return Number(await getMeta<number>("transactionCount") || 0);
  }

  export function getRecentTransactions<T extends { id: string }>(limit = 50): Promise<T[]> {
    const safeLimit = Math.max(0, Math.floor(limit));
    if (!safeLimit) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      const store = requireDatabase().transaction(STORE, "readonly").objectStore(STORE);
      cursorRows<T>(store, "byRecent", null, "prev", safeLimit).then(resolve, reject);
    });
  }

  export function searchTransactions<T extends { id: string; description?: string; entries?: Array<{ account?: string; displayName?: string }> }>(
    query: string,
    limit = 50,
    account?: string,
    start?: string,
    end?: string
  ): Promise<{ records: T[]; total: number }> {
    const needle = query.trim().toLowerCase();
    const safeLimit = Math.max(0, Math.floor(limit));
    if (!needle || !safeLimit) return Promise.resolve({ records: [], total: 0 });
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
      const records: T[] = [];
      let total = 0;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve({ records, total });
          return;
        }
        const record = cursor.value as T;
        const descriptionMatch = String(record.description || "").toLowerCase().includes(needle);
        const accountMatch = (record.entries || []).some(entry => String(entry.displayName || entry.account || "").toLowerCase().includes(needle));
        if (descriptionMatch || accountMatch) {
          total++;
          if (records.length < safeLimit) records.push(record);
        }
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    });
  }

  export function getRecentTransactionsByAccount<T extends { id: string }>(account: string, limit = 50): Promise<T[]> {
    const safeLimit = Math.max(0, Math.floor(limit));
    if (!safeLimit) return Promise.resolve([]);
    const prefix = accountKeyPart(account) + "|";
    const range = IDBKeyRange.bound(prefix, prefix + "\uffff");
    return new Promise((resolve, reject) => {
      const store = requireDatabase().transaction(STORE, "readonly").objectStore(STORE);
      cursorRows<T>(store, "byAccountDate", range, "prev", safeLimit).then(resolve, reject);
    });
  }

  export async function getTransactionsByDateRange<T extends { id: string }>(
    start: string,
    end: string,
    account?: string,
    limit = 50
  ): Promise<{ records: T[]; total: number }> {
    const safeLimit = Math.max(0, Math.floor(limit));
    const store = requireDatabase().transaction(STORE, "readonly").objectStore(STORE);
    const indexName = account ? "byAccountDate" : "byDate";
    const range = account
      ? IDBKeyRange.bound(accountKeyPart(account) + "|" + (start || ""), accountKeyPart(account) + "|" + (end || "\uffff"))
      : IDBKeyRange.bound(start || "", end || "\uffff");
    const index = store.index(indexName);
    const [records, total] = await Promise.all([
      cursorRows<T>(store, indexName, range, "prev", safeLimit),
      new Promise<number>((resolve, reject) => {
        const request = index.count(range);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      })
    ]);
    return { records, total };
  }

  function movementSignaturesByAccount(record: StoredTransaction | undefined): Map<string, string> {
    const signatures = new Map<string, string[]>();
    for (const entry of record?.entries || []) {
      const account = WalletDomain.canonicalPartitionKey(entry.account);
      const counts = Array.from({ length: 9 }, (_, index) => Number(entry.counts[index] ?? 0));
      const digitalCents = Math.round(Number(entry.digital ?? 0) * 100);
      if (digitalCents === 0 && counts.every(count => count === 0)) continue;
      const values = signatures.get(account) || [];
      values.push(counts.join(",") + "|" + digitalCents);
      signatures.set(account, values);
    }
    return new Map([...signatures].map(([account, values]) => [account, values.sort().join(";")]));
  }
  function reactivateRetiredPartitionsForMovement(tx: IDBTransaction, previous: StoredTransaction | undefined, next: StoredTransaction): void {
    const before = movementSignaturesByAccount(previous);
    const after = movementSignaturesByAccount(next);
    const partitions = tx.objectStore(PARTITIONS);
    for (const [account, signature] of after) {
      if (!signature || signature === before.get(account)) continue;
      const request = partitions.get(account);
      request.onsuccess = () => {
        const partition = request.result as PartitionRecord | undefined;
        if (partition?.isRetired === true) { partition.isRetired = false; partitions.put(partition); }
      };
      request.onerror = () => tx.abort();
    }
  }
  function unretirePartitionsWithNonZeroPosition(tx: IDBTransaction, deltas: Map<string, SummaryDelta>): void {
    const partitions = tx.objectStore(PARTITIONS);
    const summaries = tx.objectStore(ACCOUNT_SUMMARIES);
    for (const [account, delta] of deltas) {
      if (delta.counts.every(count => count === 0) && delta.digitalCents === 0) continue;
      const partitionRequest = partitions.get(account);
      partitionRequest.onsuccess = () => {
        const partition = partitionRequest.result as PartitionRecord | undefined;
        if (partition?.isRetired !== true) return;
        const summaryRequest = summaries.get(account);
        summaryRequest.onsuccess = () => {
          const summary = summaryRequest.result as AccountSummary | undefined;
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

  export function saveTransaction<T extends StoredTransaction>(
    item: T,
    goalUpdates: readonly { account: string; goal: PartitionGoalConfig | null }[] = []
  ): Promise<void> {
    const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META, PARTITIONS], "readwrite");
    const transactions = tx.objectStore(STORE);
    const partitions = tx.objectStore(PARTITIONS);
    const request = transactions.get(item.id);
    request.onsuccess = () => {
      const previous = request.result as StoredTransaction | undefined;
      const deltas = new Map<string, SummaryDelta>();
      try {
        if (previous) addRecordDelta(deltas, previous, -1);
        addRecordDelta(deltas, item, 1);
        const seen = new Set<string>();
        for (const update of goalUpdates) {
          if (!update.account || seen.has(update.account)) throw new Error("A partition goal can only be configured once per transaction.");
          seen.add(update.account);
          if (update.goal && (!Number.isSafeInteger(update.goal.targetCents) || update.goal.targetCents <= 0 ||
              !/^\d{4}-\d{2}-\d{2}$/.test(update.goal.targetDate) ||
              !/^\d{4}-\d{2}-\d{2}$/.test(update.goal.createdDate) ||
              update.goal.targetDate < update.goal.createdDate || !update.goal.schedule ||
              !["none", "daily", "weekly", "monthly"].includes(update.goal.schedule.frequency) ||
              (update.goal.schedule.frequency === "weekly" && (!Number.isInteger(update.goal.schedule.weekday) || update.goal.schedule.weekday! < 0 || update.goal.schedule.weekday! > 6)) ||
              (update.goal.schedule.frequency === "monthly" && (!Number.isInteger(update.goal.schedule.monthDay) || update.goal.schedule.monthDay! < 1 || update.goal.schedule.monthDay! > 31)) ||
              !Number.isSafeInteger(update.goal.preferredCents) || update.goal.preferredCents < 0 ||
              !/^([01]\d|2[0-3]):[0-5]\d$/.test(update.goal.reminderTime))) {
            throw new Error("A savings goal needs a valid target, date, schedule, and reminder time.");
          }
        }
      } catch {
        tx.abort();
        return;
      }
      for (const update of goalUpdates) {
        const partitionRequest = partitions.get(update.account);
        partitionRequest.onsuccess = () => {
          const current = partitionRequest.result as PartitionRecord | undefined;
          if (!current || (current.isRetired && update.goal)) { tx.abort(); return; }
          if (update.goal) current.goal = { ...update.goal, schedule: { ...update.goal.schedule } };
          else delete current.goal;
          partitions.put(current);
        };
        partitionRequest.onerror = () => tx.abort();
      }
      transactions.put(withIndexes(item));
      writeSummaryDeltas(tx, deltas);
      reactivateRetiredPartitionsForMovement(tx, previous, item);
      unretirePartitionsWithNonZeroPosition(tx, deltas);
      if (!previous) adjustTransactionCount(tx, 1);
      updateHasHistoricalData(tx, [item]);
    };
    request.onerror = () => tx.abort();
    return transactionCompletion(tx, "Could not save transaction.", "Saving transaction was interrupted.");
  }



  export function restoreDeletedTransaction<T extends StoredTransaction>(item: T): Promise<void> {
    const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META, PARTITIONS], "readwrite");
    const transactions = tx.objectStore(STORE);
    const request = transactions.get(item.id);
    request.onsuccess = () => {
      if (request.result) {
        tx.abort();
        return;
      }
      const deltas = new Map<string, SummaryDelta>();
      try {
        addRecordDelta(deltas, item, 1);
      } catch {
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

  export function deleteTransaction(id: string): Promise<void> {
    const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META, PARTITIONS], "readwrite");
    const transactions = tx.objectStore(STORE);
    const request = transactions.get(id);
    request.onsuccess = () => {
      const previous = request.result as StoredTransaction | undefined;
      if (!previous) return;
      const deltas = new Map<string, SummaryDelta>();
      try {
        addRecordDelta(deltas, previous, -1);
      } catch {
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

  export function rebuildAccountSummaries(): Promise<void> {
    const tx = requireDatabase().transaction([STORE, ACCOUNT_SUMMARIES, META], "readwrite");
    const transactions = tx.objectStore(STORE);
    const summaryStore = tx.objectStore(ACCOUNT_SUMMARIES);
    const metadataStore = tx.objectStore(META);
    const summaries = new Map<string, SummaryAccumulator>();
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
        const record = cursor.value as StoredTransaction;
        const entries = record.entries.map(entry => normalizeStoredMovement(entry));
        const normalized = { ...record, entries };
        cursor.update(withIndexes(normalized));
        addRecordToSummaryMap(summaries, normalized);
        transactionCount++;
        hasHistoricalData ||= record.imported === true;
        cursor.continue();
      } catch {
        tx.abort();
      }
    };
    return transactionCompletion(tx, "Could not rebuild account summaries.", "Summary rebuild was interrupted.");
  }
}

(globalThis as typeof globalThis & { WalletStorage: typeof WalletStorage }).WalletStorage = WalletStorage;
