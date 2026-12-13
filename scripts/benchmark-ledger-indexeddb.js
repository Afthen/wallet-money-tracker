"use strict";

const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

async function run() {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end("<!doctype html><meta charset=utf-8><title>IndexedDB benchmark</title>");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.on("console", message => {
      if (message.text().startsWith("LEDGER_INDEXEDDB_PROGRESS ")) process.stdout.write(message.text() + "\n");
    });
    await page.goto("http://127.0.0.1:" + server.address().port);
    await page.addScriptTag({ path: path.join(__dirname, "../js/storage.js") });
    return await page.evaluate(async () => {
      const accountNames = Array.from({ length: 33 }, (_, index) => index === 0 ? "Wallet" : "Synthetic partition " + String(index + 1).padStart(2, "0"));
      const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
      const accountIds = new Map(accountNames.map((name, index) => [name, index]));
      const dayZero = Date.UTC(2026, 0, 1);
      const dayMs = 86400000;
      const dateFor = index => new Date(dayZero + (index % 730) * dayMs).toISOString().slice(0, 10);
      const keyFor = (account, date) => encodeURIComponent(account) + "|" + date;
      const requestValue = request => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const transactionDone = transaction => new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction aborted"));
      });
      const open = (name, schema) => new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => schema(request.result);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const remove = name => new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("Benchmark database deletion blocked: " + name));
      });
      const median = values => {
        const sorted = [...values].sort((a, b) => a - b);
        return Number(sorted[Math.floor(sorted.length / 2)].toFixed(3));
      };
      const makeRecord = index => {
        const date = dateFor(index);
        const from = accountNames[index % accountNames.length];
        const to = accountNames[(index + 1 + index % 3) % accountNames.length];
        const denomination = index % denominations.length;
        const units = index % 4 + 1;
        const digital = ((index % 50000) + 1) / 100;
        const counts = Array(9).fill(0);
        counts[denomination] = units;
        const opposite = counts.map(value => -value);
        const amount = units * denominations[denomination] + digital;
        const direction = index % 2 === 0 ? 1 : -1;
        const entries = [{ account: from, counts: counts.map(value => value * direction), digital: digital * direction, amount: amount * direction }];
        if (index % 50 < 19) entries.push({ account: to, counts: opposite.map(value => value * direction), digital: -digital * direction, amount: -amount * direction });
        const imported = index % 4 === 0;
        const createdAt = imported ? undefined : new Date(dayZero + index * 1000).toISOString();
        return { id: "synthetic-" + index, date, description: "Synthetic transaction " + index % 97,
          imported, sourceRow: imported ? index + 1 : undefined, createdAt, entries };
      };
      const recentKeyFor = record => record.imported
        ? "0|" + String(record.sourceRow || 0).padStart(16, "0")
        : "1|" + String(record.createdAt || "");
      const makeSchema = (database, kind) => {
        const transactions = database.createObjectStore("transactions", { keyPath: "id" });
        if (["indexed", "indexedCompact", "indexedDateOnly", "indexedSeparate", "normalized", "packed"].includes(kind)) {
          transactions.createIndex("byDate", "dateKey");
          transactions.createIndex("byRecent", "sortKey");
        }
        if (kind === "indexed" || kind === "indexedCompact") {
          transactions.createIndex("byAccountDate", "accountDateKeys", { multiEntry: true });
        }
        if (kind === "indexedSeparate") transactions.createIndex("byAccount", "accountNames", { multiEntry: true });
        if (kind === "normalized") {
          const movements = database.createObjectStore("movements", { keyPath: ["transactionId", "ordinal"] });
          movements.createIndex("byDate", "dateKey");
          movements.createIndex("byAccountDate", "accountDateKey");
          movements.createIndex("byTransaction", "transactionId");
        }
        if (kind === "packed") database.createObjectStore("segments", { keyPath: "segmentKey" });
      };
      const seed = async (db, kind, count) => {
        const batchSize = kind === "packed" ? 512 : 1000;
        const start = performance.now();
        for (let offset = 0; offset < count; offset += batchSize) {
          const tx = db.transaction(kind === "normalized" ? ["transactions", "movements"] : kind === "packed" ? ["transactions", "segments"] : ["transactions"], "readwrite");
          const done = transactionDone(tx);
          const transactions = tx.objectStore("transactions");
          const movements = kind === "normalized" ? tx.objectStore("movements") : null;
          const segments = kind === "packed" ? tx.objectStore("segments") : null;
          let segment = null;
          if (kind === "packed") {
            const segmentKey = "segment-" + Math.floor(offset / batchSize);
            const maxMovements = Math.min(batchSize, count - offset) * 2;
            segment = {
              segmentKey,
              accountIds: new Uint16Array(maxMovements),
              counts: new Float64Array(maxMovements * 9),
              digitalCents: new Float64Array(maxMovements),
              movementCount: maxMovements
            };
          }
          let movementOffset = 0;
          for (let i = offset; i < Math.min(count, offset + batchSize); i++) {
            const record = makeRecord(i);
            const dateKey = record.date;
            const accountDateKeys = [...new Set(record.entries.map(entry => keyFor(entry.account, dateKey)))];
            const sortKey = recentKeyFor(record);
            if (kind === "legacy") {
              transactions.put(record);
            } else if (kind === "indexed" || kind === "indexedCompact") {
              const keys = kind === "indexedCompact"
                ? [...new Set(record.entries.map(entry => entry.account))].map(name => [name, dateKey])
                : accountDateKeys;
              transactions.put({ ...record, dateKey, sortKey, accountDateKeys: keys });
            } else if (kind === "indexedDateOnly") {
              transactions.put({ ...record, dateKey, sortKey });
            } else if (kind === "indexedSeparate") {
              const accountNames = [...new Set(record.entries.map(entry => entry.account))];
              transactions.put({ ...record, dateKey, sortKey, accountNames });
            } else if (kind === "normalized") {
              transactions.put({ id: record.id, date: record.date, dateKey, description: record.description, accountDateKeys });
              record.entries.forEach((entry, ordinal) => movements.put({
                transactionId: record.id, ordinal, dateKey, account: entry.account,
                accountDateKey: keyFor(entry.account, dateKey), counts: entry.counts,
                digital: entry.digital, amount: entry.amount
              }));
            } else {
              transactions.put({
                id: record.id, date: record.date, dateKey, description: record.description,
                accountDateKeys, segmentKey: segment.segmentKey,
                movementStart: movementOffset, movementCount: record.entries.length
              });
              record.entries.forEach(entry => {
                segment.accountIds[movementOffset] = accountIds.get(entry.account);
                entry.counts.forEach((value, denomination) => {
                  segment.counts[movementOffset * 9 + denomination] = value;
                });
                segment.digitalCents[movementOffset] = Math.round(entry.digital * 100);
                movementOffset++;
              });
            }
          }
          if (kind === "packed") {
            segment.accountIds = segment.accountIds.slice(0, movementOffset);
            segment.counts = segment.counts.slice(0, movementOffset * 9);
            segment.digitalCents = segment.digitalCents.slice(0, movementOffset);
            segment.movementCount = movementOffset;
            segments.put(segment);
          }
          await done;
        }
        return Number((performance.now() - start).toFixed(3));
      };
      const queryAll = async (db, storeName) => {
        const tx = db.transaction(storeName, "readonly");
        const done = transactionDone(tx);
        const result = await requestValue(tx.objectStore(storeName).getAll());
        await done;
        return result;
      };
      const queryRange = async (db, storeName, indexName, range) => {
        const tx = db.transaction(storeName, "readonly");
        const done = transactionDone(tx);
        const result = await requestValue(tx.objectStore(storeName).index(indexName).getAll(range));
        await done;
        return result;
      };
      const queryLegacy = async (db, start, end, account) => {
        const all = await queryAll(db, "transactions");
        return all.filter(item => item.date >= start && item.date <= end && (!account || item.entries.some(entry => entry.account === account)));
      };
      const rangeFor = (start, end, account) => account
        ? IDBKeyRange.bound(keyFor(account, start), keyFor(account, end) + "\uffff")
        : IDBKeyRange.bound(start, end);
      const queryIndexed = async (db, start, end, account, compact = false) => {
        const range = account
          ? compact ? IDBKeyRange.bound([account, start], [account, end])
            : IDBKeyRange.bound(keyFor(account, start), keyFor(account, end) + "\uffff")
          : IDBKeyRange.bound(start, end);
        return queryRange(db, "transactions", account ? "byAccountDate" : "byDate", range);
      };
      const queryNormalized = async (db, start, end, account) => {
        const tx = db.transaction(["transactions", "movements"], "readonly");
        const done = transactionDone(tx);
        const txStore = tx.objectStore("transactions");
        const movementStore = tx.objectStore("movements");
        const metadataRequest = txStore.index(account ? "byAccountDate" : "byDate").getAll(rangeFor(start, end, account));
        const movementRequest = movementStore.index("byDate").getAll(IDBKeyRange.bound(start, end));
        const [metadata, allPeriodMovements] = await Promise.all([requestValue(metadataRequest), requestValue(movementRequest)]);
        const ids = new Set(metadata.map(item => item.id));
        const movements = allPeriodMovements.filter(item => ids.has(item.transactionId));
        await done;
        return { metadata, movements };
      };
      const queryPacked = async (db, start, end, account) => {
        const tx = db.transaction(["transactions", "segments"], "readonly");
        const done = transactionDone(tx);
        const metadata = await requestValue(tx.objectStore("transactions").index(account ? "byAccountDate" : "byDate").getAll(rangeFor(start, end, account)));
        const segmentKeys = [...new Set(metadata.map(item => item.segmentKey))];
        const segmentStore = tx.objectStore("segments");
        const segments = await Promise.all(segmentKeys.map(key => requestValue(segmentStore.get(key))));
        const segmentMap = new Map(segments.map(segment => [segment.segmentKey, segment]));
        const reconstructed = metadata.map(item => {
          const segment = segmentMap.get(item.segmentKey);
          const entries = [];
          for (let movement = item.movementStart; movement < item.movementStart + item.movementCount; movement++) {
            const counts = Array.from(segment.counts.slice(movement * 9, movement * 9 + 9));
            const digital = segment.digitalCents[movement] / 100;
            entries.push({ account: accountNames[segment.accountIds[movement]], counts, digital });
          }
          return { id: item.id, date: item.date, description: item.description, entries };
        });
        await done;
        return reconstructed;
      };
      const aggregateEnvelope = rows => {
        const totals = new Map();
        for (const row of rows) for (const entry of row.entries) totals.set(entry.account, (totals.get(entry.account) || 0) + entry.amount);
        return totals;
      };
      const aggregateNormalized = rows => {
        const totals = new Map();
        for (const row of rows) totals.set(row.account, (totals.get(row.account) || 0) + row.amount);
        return totals;
      };
      const aggregatePacked = segments => {
        const totals = new Map();
        for (const segment of segments) for (let i = 0; i < segment.movementCount; i++) {
          const name = accountNames[segment.accountIds[i]];
          const value = segment.counts.slice(i * 9, i * 9 + 9).reduce((sum, count, denomination) => sum + count * denominations[denomination], 0) + segment.digitalCents[i] / 100;
          totals.set(name, (totals.get(name) || 0) + value);
        }
        return totals;
      };
      const sameTotals = (left, right) => {
        if (!right || left.size !== right.size) return false;
        for (const [name, value] of left) if (!right.has(name) || Math.abs(value - right.get(name)) > 1e-7) return false;
        return true;
      };
      const queryRecent = async (db, kind, limit) => {
        if (kind === "legacy") {
          const rows = await queryAll(db, "transactions");
          return rows.sort((a, b) => recentKeyFor(a).localeCompare(recentKeyFor(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(-limit).reverse();
        }
        const tx = db.transaction("transactions", "readonly");
        const done = transactionDone(tx);
        const rows = [];
        await new Promise((resolve, reject) => {
          const request = tx.objectStore("transactions").index("byRecent").openCursor(null, "prev");
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor || rows.length >= limit) { resolve(); return; }
            rows.push(cursor.value);
            cursor.continue();
          };
          request.onerror = () => reject(request.error);
        });
        await done;
        return rows;
      };
      const updateDerivedIndexes = (record, kind) => {
        if (kind === "legacy") {
          delete record.dateKey;
          delete record.accountDateKeys;
          delete record.accountNames;
          return record;
        }
        record.dateKey = record.date;
        record.sortKey = recentKeyFor(record);
        const names = [...new Set(record.entries.map(entry => entry.account))];
        if (kind === "indexed") record.accountDateKeys = names.map(name => keyFor(name, record.dateKey));
        else if (kind === "indexedCompact") record.accountDateKeys = names.map(name => [name, record.dateKey]);
        else if (kind === "indexedSeparate") record.accountNames = names;
        return record;
      };
      const measureEdit100 = async (db, kind, ids, repeat) => {
        const start = performance.now();
        const tx = db.transaction("transactions", "readwrite");
        const done = transactionDone(tx);
        const store = tx.objectStore("transactions");
        for (const id of ids) {
          const request = store.get(id);
          request.onsuccess = () => {
            const record = request.result;
            if (!record) return;
            record.entries[0].account = "Edited account " + repeat;
            store.put(updateDerivedIndexes(record, kind));
          };
        }
        await done;
        return performance.now() - start;
      };
      const measureRestoreConflictLookup = async (db, kind, ids) => {
        const start = performance.now();
        let existing;
        if (kind === "legacy") {
          const rows = await queryAll(db, "transactions");
          const known = new Set(rows.map(item => item.id));
          existing = ids.filter(id => known.has(id)).length;
        } else {
          const tx = db.transaction("transactions", "readonly");
          const done = transactionDone(tx);
          const store = tx.objectStore("transactions");
          const results = await Promise.all(ids.map(id => requestValue(store.get(id))));
          await done;
          existing = results.filter(Boolean).length;
        }
        return { elapsedMs: performance.now() - start, existing };
      };
      const measureBulkRestore500 = async (db, kind, count, repeat) => {
        const start = performance.now();
        const tx = db.transaction("transactions", "readwrite");
        const done = transactionDone(tx);
        const store = tx.objectStore("transactions");
        for (let i = 0; i < 500; i++) {
          const record = makeRecord(count + 1000 + repeat * 500 + i);
          store.add(updateDerivedIndexes(record, kind));
        }
        await done;
        return performance.now() - start;
      };
      const dateStart = "2026-04-01", dateEnd = "2026-04-30", account = "Wallet";
      const scales = [1440, 50000, 100000];
      const output = [];
      const queryDateIndexed = async (db, start, end, selectedAccount) => {
        const rows = await queryRange(db, "transactions", "byDate", IDBKeyRange.bound(start, end));
        return selectedAccount ? rows.filter(item => item.entries.some(entry => entry.account === selectedAccount)) : rows;
      };
      const queryCandidate = async (db, kind, start, end, selectedAccount) => {
        if (kind === "legacy") return queryLegacy(db, start, end, selectedAccount);
        if (kind === "indexed") return queryIndexed(db, start, end, selectedAccount);
        if (kind === "indexedCompact") return queryIndexed(db, start, end, selectedAccount, true);
        if (kind === "indexedDateOnly" || kind === "indexedSeparate") return queryDateIndexed(db, start, end, selectedAccount);
        if (kind === "normalized") return (await queryNormalized(db, start, end, selectedAccount)).metadata;
        return queryPacked(db, start, end, selectedAccount);
      };
      const queryAccountAll = async (db, kind, selectedAccount) => {
        if (kind === "indexed") return queryRange(db, "transactions", "byAccountDate", IDBKeyRange.bound(keyFor(selectedAccount, ""), keyFor(selectedAccount, "\uffff")));
        if (kind === "indexedCompact") return queryRange(db, "transactions", "byAccountDate", IDBKeyRange.bound([selectedAccount, ""], [selectedAccount, "\uffff"]));
        if (kind === "indexedSeparate") return queryRange(db, "transactions", "byAccount", IDBKeyRange.only(selectedAccount));
        const rows = await queryAll(db, kind === "normalized" ? "transactions" : "transactions");
        return rows.filter(item => (item.entries || []).some(entry => entry.account === selectedAccount) || (item.accountNames || []).includes(selectedAccount));
      };
      for (const count of scales) {
        const candidates = {};
        let canonicalDateIds = null;
        let canonicalAccountDateIds = null;
        let canonicalAccountAllIds = null;
        let canonicalRecentIds = null;
        let canonicalTotals = null;
        const candidateKinds = ["legacy", "indexed", "indexedCompact", "indexedDateOnly", "indexedSeparate"];
        for (const kind of candidateKinds) {
          const name = "ledger-bench-" + kind + "-" + count;
          await remove(name).catch(() => {});
          const db = await open(name, database => makeSchema(database, kind));
          const before = (await navigator.storage.estimate()).usage || 0;
          const writeMs = await seed(db, kind, count);
          const after = (await navigator.storage.estimate()).usage || 0;
          const dateQueryRuns = [];
          const accountDateQueryRuns = [];
          const accountAllQueryRuns = [];
          const recentQueryRuns = [];
          const editRuns = [];
          const restoreLookupRuns = [];
          const bulkRestoreRuns = [];
          const aggregateRuns = [];
          let dateResultCount = 0;
          let accountDateResultCount = 0;
          let accountAllResultCount = 0;
          let recentResultCount = 0;
          const restoreIds = [
            ...Array.from({ length: 500 }, (_, i) => "synthetic-" + i),
            ...Array.from({ length: 500 }, (_, i) => "restore-missing-" + i)
          ];
          let restoreConflictCount = 0;
          const editIds = [];
          for (let repeat = 0; repeat < 3; repeat++) {
            const dateStartTime = performance.now();
            const dateRows = await queryCandidate(db, kind, dateStart, dateEnd, null);
            dateQueryRuns.push(performance.now() - dateStartTime);
            const dateIds = dateRows.map(item => item.id).sort();
            dateResultCount = dateIds.length;
            if (kind === "legacy" && repeat === 0) canonicalDateIds = dateIds;
            else if (JSON.stringify(dateIds) !== JSON.stringify(canonicalDateIds)) throw new Error(kind + " returned a different date-range transaction set.");
            const accountStartTime = performance.now();
            const accountRows = await queryCandidate(db, kind, dateStart, dateEnd, account);
            accountDateQueryRuns.push(performance.now() - accountStartTime);
            const accountIdsForRange = accountRows.map(item => item.id).sort();
            accountDateResultCount = accountIdsForRange.length;
            if (kind === "legacy" && repeat === 0) canonicalAccountDateIds = accountIdsForRange;
            else if (JSON.stringify(accountIdsForRange) !== JSON.stringify(canonicalAccountDateIds)) throw new Error(kind + " returned a different account/date transaction set.");
            const accountAllStart = performance.now();
            const accountAllRows = await queryAccountAll(db, kind, account);
            accountAllQueryRuns.push(performance.now() - accountAllStart);
            const accountAllIds = accountAllRows.map(item => item.id).sort();
            accountAllResultCount = accountAllIds.length;
            if (kind === "legacy" && repeat === 0) canonicalAccountAllIds = accountAllIds;
            else if (JSON.stringify(accountAllIds) !== JSON.stringify(canonicalAccountAllIds)) throw new Error(kind + " returned a different all-time account transaction set.");
            const recentStart = performance.now();
            const recentRows = await queryRecent(db, kind, 50);
            recentQueryRuns.push(performance.now() - recentStart);
            const recentIds = recentRows.map(item => item.id);
            recentResultCount = recentIds.length;
            if (kind === "legacy" && repeat === 0) canonicalRecentIds = recentIds;
            else if (JSON.stringify(recentIds) !== JSON.stringify(canonicalRecentIds)) {
              const expected = new Set(canonicalRecentIds);
              const actual = new Set(recentIds);
              throw new Error(kind + " recent-history mismatch: expected=" + canonicalRecentIds.slice(0, 8).join(",") +
                " actual=" + recentIds.slice(0, 8).join(",") +
                " missing=" + [...expected].filter(id => !actual.has(id)).slice(0, 8).join(",") +
                " extra=" + [...actual].filter(id => !expected.has(id)).slice(0, 8).join(","));
            }
            if (repeat === 0) editIds.push(...accountAllRows.slice(0, 100).map(item => item.id));
            const aggregateStart = performance.now();
            const totals = aggregateEnvelope(await queryAll(db, "transactions"));
            if (totals.size !== accountNames.length) throw new Error(kind + " aggregation omitted an account.");
            if (kind === "legacy" && repeat === 0) canonicalTotals = totals;
            else if (!sameTotals(totals, canonicalTotals)) throw new Error(kind + " aggregation changed account balances.");
            aggregateRuns.push(performance.now() - aggregateStart);
          }
          for (let repeat = 0; repeat < 3; repeat++) {
            editRuns.push(await measureEdit100(db, kind, editIds, repeat));
            const restore = await measureRestoreConflictLookup(db, kind, restoreIds);
            restoreLookupRuns.push(restore.elapsedMs);
            restoreConflictCount = restore.existing;
            if (restoreConflictCount !== 500) throw new Error(kind + " restore conflict lookup did not find exactly 500 existing IDs.");
            bulkRestoreRuns.push(await measureBulkRestore500(db, kind, count, repeat));
          }
          candidates[kind] = {
            writeMs,
            storageUsageDeltaBytes: Math.max(0, after - before),
            dateQueryMedianMs: median(dateQueryRuns),
            accountDateQueryMedianMs: median(accountDateQueryRuns),
            accountAllQueryMedianMs: median(accountAllQueryRuns),
            recent50QueryMedianMs: median(recentQueryRuns),
            edit100MedianMs: median(editRuns),
            restoreConflictLookup1000MedianMs: median(restoreLookupRuns),
            bulkRestore500MedianMs: median(bulkRestoreRuns),
            fullAggregationMedianMs: median(aggregateRuns),
            dateResultCount,
            accountDateResultCount,
            accountAllResultCount,
            recentResultCount,
            restoreConflictCount,
            measuredRepetitions: 3
          };
          console.log("LEDGER_INDEXEDDB_PROGRESS " + JSON.stringify({ transactions: count, candidate: kind, writeMs }));
          db.close();
          await remove(name);
        }
        const expectedDate = candidates.legacy.dateResultCount;
        const expectedAccount = candidates.legacy.accountDateResultCount;
        const expectedAllAccount = candidates.legacy.accountAllResultCount;
        const expectedRecent = candidates.legacy.recentResultCount;
        if (candidateKinds.filter(kind => kind !== "legacy").some(kind => candidates[kind].dateResultCount !== expectedDate || candidates[kind].accountDateResultCount !== expectedAccount || candidates[kind].accountAllResultCount !== expectedAllAccount || candidates[kind].recentResultCount !== expectedRecent || candidates[kind].restoreConflictCount !== 500)) {
          throw new Error("IndexedDB candidates returned different date/account query result counts.");
        }
        output.push({ transactions: count, candidates });
        console.log("LEDGER_INDEXEDDB_PROGRESS " + JSON.stringify({ transactions: count, completed: true }));
      }
      await remove("wallet-money-tracker").catch(() => {});
      await WalletStorage.openDatabase(value => String(value ?? ""));
      const expectedSummaryRows = records => {
        const summaries = new Map();
        for (const record of records) {
          const touched = new Set();
          for (const entry of record.entries) {
            let summary = summaries.get(entry.account);
            if (!summary) {
              summary = { account: entry.account, counts: Array(9).fill(0), digitalCents: 0, transactionCount: 0 };
              summaries.set(entry.account, summary);
            }
            entry.counts.forEach((count, index) => { summary.counts[index] += count; });
            summary.digitalCents += Math.round(entry.digital * 100);
            touched.add(entry.account);
          }
          for (const account of touched) summaries.get(account).transactionCount++;
        }
        return [...summaries.values()].sort((a, b) => a.account.localeCompare(b.account));
      };
      const assertSummaryRows = async records => {
        const actual = await WalletStorage.getAccountSummaries();
        const expected = expectedSummaryRows(records);
        const normalized = rows => rows.map(row => ({
          account: row.account, counts: row.counts, digitalCents: row.digitalCents, transactionCount: row.transactionCount
        })).sort((a, b) => a.account.localeCompare(b.account));
        if (JSON.stringify(normalized(actual)) !== JSON.stringify(normalized(expected))) {
          throw new Error("Derived account summaries differ from the independent synthetic ledger oracle.");
        }
      };
      const emptySummaryProbe = makeRecord(500000);
      await WalletStorage.commitBackupRestore([emptySummaryProbe], null, false, 1);
      const emptySummaryProbeState = {
        transactionCount: await WalletStorage.getTransactionCount(),
        summaries: await WalletStorage.getAccountSummaries()
      };
      const expectedEmptySummaryCount = new Set(emptySummaryProbe.entries.map(entry => entry.account)).size;
      await assertSummaryRows([emptySummaryProbe]);
      if (emptySummaryProbeState.transactionCount !== 1 || emptySummaryProbeState.summaries.length !== expectedEmptySummaryCount) {
        throw new Error("Empty-summary restore did not create the exact derived summaries: " +
          JSON.stringify({
            transactionCount: emptySummaryProbeState.transactionCount,
            summaryCount: emptySummaryProbeState.summaries.length,
            expectedSummaryCount: expectedEmptySummaryCount
          }));
      }
      await WalletStorage.deleteTransaction(emptySummaryProbe.id);
      if (await WalletStorage.getTransactionCount() !== 0 || (await WalletStorage.getAccountSummaries()).length !== 0) {
        throw new Error("Deleting the empty-summary probe did not return storage to an empty state.");
      }
      const malformedRestore = { ...makeRecord(500001), entries: [{ account: "Malformed", counts: Array(8).fill(1), digital: 0 }] };
      let malformedRestoreRejected = false;
      try {
        await WalletStorage.commitBackupRestore([makeRecord(500002), malformedRestore], null, false, 2);
      } catch {
        malformedRestoreRejected = true;
      }
      if (!malformedRestoreRejected || await WalletStorage.getTransactionCount() !== 0 ||
          (await WalletStorage.getAccountSummaries()).length !== 0 || await WalletStorage.getTransaction("synthetic-500002")) {
        throw new Error("Malformed restore did not roll back records, summaries, and count atomically.");
      }
      const storageApiRecords = [];
      const saveRuns = [];
      for (let repeat = 0; repeat < 3; repeat++) {
        const items = Array.from({ length: 100 }, (_, index) => makeRecord(200000 + repeat * 100 + index));
        const start = performance.now();
        for (const item of items) await WalletStorage.saveTransaction(item);
        saveRuns.push(performance.now() - start);
        storageApiRecords.push(...items);
        await assertSummaryRows(storageApiRecords);
      }
      const restoreRuns = [];
      for (let repeat = 0; repeat < 3; repeat++) {
        const items = Array.from({ length: 500 }, (_, index) => makeRecord(300000 + repeat * 500 + index));
        const start = performance.now();
        await WalletStorage.commitBackupRestore(items, null, false, items.length);
        restoreRuns.push(performance.now() - start);
        storageApiRecords.push(...items);
        await assertSummaryRows(storageApiRecords);
      }
      const singleAccountRestoreRuns = [];
      for (let repeat = 0; repeat < 3; repeat++) {
        const items = Array.from({ length: 500 }, (_, index) => {
          const record = makeRecord(400000 + repeat * 500 + index);
          return { ...record, entries: record.entries.map(entry => ({ ...entry, account: "Single benchmark wallet" })) };
        });
        const start = performance.now();
        await WalletStorage.commitBackupRestore(items, null, false, items.length);
        singleAccountRestoreRuns.push(performance.now() - start);
        storageApiRecords.push(...items);
        await assertSummaryRows(storageApiRecords);
      }
      const storageApiCount = await WalletStorage.getTransactionCount();
      const storageApiSummaries = await WalletStorage.getAccountSummaries();
      if (storageApiCount !== 3300 || storageApiSummaries.length !== accountNames.length + 1) {
        throw new Error("Real storage API benchmark did not preserve transaction-count and account-summary invariants: " +
          JSON.stringify({ storageApiCount, summaryCount: storageApiSummaries.length }));
      }
      return {
        environment: { userAgent: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency || null },
        methodology: "Real Chromium IndexedDB with chronological synthetic records; five raw schema candidates at 1,440 and 50,000 transactions, then unindexed baseline versus selected indexed envelope at 100,000; plus actual WalletStorage.saveTransaction (100 sequential writes) and WalletStorage.commitBackupRestore (500-record atomic restore) repeated three times with 33-account and one-account fixtures to isolate summary fan-out. All data synthetic. Storage estimate is browser-origin quota telemetry and may be approximate. Not physical Android hardware.",
        results: output,
        storageApi: {
          saveTransaction100MedianMs: median(saveRuns),
          commitBackupRestore500MedianMs: median(restoreRuns),
          commitBackupRestore500SingleAccountMedianMs: median(singleAccountRestoreRuns),
          transactionCount: storageApiCount,
          accountSummaryCount: storageApiSummaries.length,
          measuredRepetitions: 3,
          summaryWriteStrategyCases: {
            dense33AccountRestore: "covered by the 33-account restore against 33 existing summaries",
            sparseSingleAccountRestore: "covered by the single-account restore against the existing summary set",
            emptySummaryRestore: "passed",
            malformedRestoreRollback: "passed"
          }
        }
      };
    });
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
run().then(result => process.stdout.write("LEDGER_INDEXEDDB_BENCHMARK " + JSON.stringify(result) + "\n"))
  .catch(error => { process.stderr.write(String(error && error.stack || error) + "\n"); process.exitCode = 1; });
