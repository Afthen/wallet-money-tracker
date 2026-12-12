"use strict";

const http = require("node:http");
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
    return await page.evaluate(async () => {
      const accountNames = ["Wallet", "Bank", "Reserve", "Travel envelope", "Cash jar", "Digital wallet", "Emergency fund"];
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
        return {
          id: "synthetic-" + index, date, description: "Synthetic transfer " + index % 97,
          entries: [
            { account: from, counts, digital, amount },
            { account: to, counts: opposite, digital: -digital, amount: -amount }
          ]
        };
      };
      const makeSchema = (database, kind) => {
        const transactions = database.createObjectStore("transactions", { keyPath: "id" });
        if (kind === "indexed" || kind === "normalized" || kind === "packed") {
          transactions.createIndex("byDate", "dateKey");
          transactions.createIndex("byAccountDate", "accountDateKeys", { multiEntry: true });
        }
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
            if (kind === "legacy") {
              transactions.put(record);
            } else if (kind === "indexed") {
              transactions.put({ ...record, dateKey, accountDateKeys });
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
      const queryIndexed = async (db, start, end, account) =>
        queryRange(db, "transactions", account ? "byAccountDate" : "byDate", rangeFor(start, end, account));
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
      const dateStart = "2026-04-01", dateEnd = "2026-04-30", account = "Wallet";
      const scales = [1440, 50000];
      const output = [];
      for (const count of scales) {
        const candidates = {};
        for (const kind of ["legacy", "indexed", "normalized", "packed"]) {
          const name = "ledger-bench-" + kind + "-" + count;
          await remove(name).catch(() => {});
          const db = await open(name, database => makeSchema(database, kind));
          const before = (await navigator.storage.estimate()).usage || 0;
          const writeMs = await seed(db, kind, count);
          const after = (await navigator.storage.estimate()).usage || 0;
          const queryRuns = [];
          const aggregateRuns = [];
          let resultCount = 0;
          for (let repeat = 0; repeat < 3; repeat++) {
            const start = performance.now();
            if (kind === "legacy") resultCount = (await queryLegacy(db, dateStart, dateEnd, account)).length;
            else if (kind === "indexed") resultCount = (await queryIndexed(db, dateStart, dateEnd, account)).length;
            else if (kind === "normalized") resultCount = (await queryNormalized(db, dateStart, dateEnd, account)).metadata.length;
            else resultCount = (await queryPacked(db, dateStart, dateEnd, account)).length;
            queryRuns.push(performance.now() - start);
            const aggregateStart = performance.now();
            if (kind === "normalized") {
              const rows = await queryAll(db, "movements");
              const totals = aggregateNormalized(rows);
              if (totals.size !== accountNames.length) throw new Error("Normalized aggregation omitted an account.");
            } else if (kind === "packed") {
              const segments = await queryAll(db, "segments");
              const totals = aggregatePacked(segments);
              if (totals.size !== accountNames.length) throw new Error("Packed aggregation omitted an account.");
            } else {
              const rows = await queryAll(db, "transactions");
              const totals = aggregateEnvelope(rows);
              if (totals.size !== accountNames.length) throw new Error("Envelope aggregation omitted an account.");
            }
            aggregateRuns.push(performance.now() - aggregateStart);
          }
          candidates[kind] = {
            writeMs,
            storageUsageDeltaBytes: Math.max(0, after - before),
            accountDateQueryMedianMs: median(queryRuns),
            fullAggregationMedianMs: median(aggregateRuns),
            accountDateResultCount: resultCount,
            measuredRepetitions: 3
          };
          console.log("LEDGER_INDEXEDDB_PROGRESS " + JSON.stringify({ transactions: count, candidate: kind, writeMs }));
          db.close();
          await remove(name);
        }
        const expected = candidates.legacy.accountDateResultCount;
        if (["indexed", "normalized", "packed"].some(kind => candidates[kind].accountDateResultCount !== expected)) {
          throw new Error("IndexedDB candidates returned different account/date query result counts.");
        }
        output.push({ transactions: count, candidates });
        console.log("LEDGER_INDEXEDDB_PROGRESS " + JSON.stringify({ transactions: count, completed: true }));
      }
      return {
        environment: { userAgent: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency || null },
        methodology: "Real Chromium IndexedDB with chronological synthetic records; 1,000-record write transactions (512 transaction packed segments); three query/aggregation repetitions reported as medians; storage estimate is browser-origin quota telemetry and may be approximate. Not physical Android hardware.",
        results: output
      };
    });
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
run().then(result => process.stdout.write("LEDGER_INDEXEDDB_BENCHMARK " + JSON.stringify(result) + "\n"))
  .catch(error => { process.stderr.write(String(error && error.stack || error) + "\n"); process.exitCode = 1; });
