"use strict";

const http = require("node:http");
const { chromium } = require("playwright");

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))].toFixed(3));
}
async function run() {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end("<!doctype html><meta charset=utf-8><title>IndexedDB benchmark</title>");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    page.on("console", message => { if (message.text().startsWith("LEDGER_INDEXEDDB_PROGRESS ")) process.stdout.write(message.text() + "\\n"); });
    await page.goto("http://127.0.0.1:" + server.address().port);
    return await page.evaluate(async () => {
      const accountNames = ["Wallet", "Bank", "Reserve", "Travel envelope", "Cash jar", "Digital wallet", "Emergency fund"];
      const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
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
        const date = dateFor(index * 17);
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
      const seed = async (db, kind, count) => {
        const batchSize = 1000;
        const start = performance.now();
        for (let offset = 0; offset < count; offset += batchSize) {
          const tx = db.transaction(kind === "normalized" ? ["transactions", "movements"] : ["transactions"], "readwrite");
          const transactions = tx.objectStore("transactions");
          const movements = kind === "normalized" ? tx.objectStore("movements") : null;
          for (let i = offset; i < Math.min(count, offset + batchSize); i++) {
            const record = makeRecord(i);
            if (kind === "legacy") {
              transactions.put(record);
            } else if (kind === "indexed") {
              const dateKey = record.date;
              const accountDateKeys = [...new Set(record.entries.map(entry => keyFor(entry.account, dateKey)))];
              transactions.put({ ...record, dateKey, accountDateKeys });
            } else {
              const dateKey = record.date;
              const accountDateKeys = [...new Set(record.entries.map(entry => keyFor(entry.account, dateKey)))];
              transactions.put({ id: record.id, date: record.date, dateKey, description: record.description, accountDateKeys });
              record.entries.forEach((entry, ordinal) => movements.put({
                transactionId: record.id, ordinal, dateKey, account: entry.account,
                accountDateKey: keyFor(entry.account, dateKey), counts: entry.counts,
                digital: entry.digital, amount: entry.amount
              }));
            }
          }
          await transactionDone(tx);
        }
        return Number((performance.now() - start).toFixed(3));
      };
      const queryAll = async (db, storeName) => {
        const tx = db.transaction(storeName, "readonly");
        const result = await requestValue(tx.objectStore(storeName).getAll());
        await transactionDone(tx);
        return result;
      };
      const queryRange = async (db, storeName, indexName, range) => {
        const tx = db.transaction(storeName, "readonly");
        const result = await requestValue(tx.objectStore(storeName).index(indexName).getAll(range));
        await transactionDone(tx);
        return result;
      };
      const queryLegacy = async (db, start, end, account) => {
        const all = await queryAll(db, "transactions");
        return all.filter(item => item.date >= start && item.date <= end && (!account || item.entries.some(entry => entry.account === account)));
      };
      const queryIndexed = async (db, start, end, account) => {
        const range = account
          ? IDBKeyRange.bound(keyFor(account, start), keyFor(account, end) + "\uffff")
          : IDBKeyRange.bound(start, end);
        return queryRange(db, "transactions", account ? "byAccountDate" : "byDate", range);
      };
      const queryNormalized = async (db, start, end, account) => {
        const range = account
          ? IDBKeyRange.bound(keyFor(account, start), keyFor(account, end) + "\uffff")
          : IDBKeyRange.bound(start, end);
        const tx = db.transaction(["transactions", "movements"], "readonly");
        const txStore = tx.objectStore("transactions");
        const movementStore = tx.objectStore("movements");
        const metadataRequest = txStore.index(account ? "byAccountDate" : "byDate").getAll(range);
        const movementRequest = movementStore.index("byDate").getAll(IDBKeyRange.bound(start, end));
        const [metadata, allPeriodMovements] = await Promise.all([requestValue(metadataRequest), requestValue(movementRequest)]);
        const ids = new Set(metadata.map(item => item.id));
        const movements = allPeriodMovements.filter(item => ids.has(item.transactionId));
        await transactionDone(tx);
        return { metadata, movements };
      };
      const dateStart = "2026-04-01", dateEnd = "2026-04-30", account = "Wallet";
      const scales = [1440, 50000];
      const output = [];
      for (const count of scales) {
        const candidates = {};
        for (const kind of ["legacy", "indexed", "normalized"]) {
          const name = "ledger-bench-" + kind + "-" + count;
          await remove(name).catch(() => {});
          const db = await open(name, database => {
            const transactions = database.createObjectStore("transactions", { keyPath: "id" });
            if (kind === "indexed") {
              transactions.createIndex("byDate", "dateKey");
              transactions.createIndex("byAccountDate", "accountDateKeys", { multiEntry: true });
            } else if (kind === "normalized") {
              transactions.createIndex("byDate", "dateKey");
              transactions.createIndex("byAccountDate", "accountDateKeys", { multiEntry: true });
              const movements = database.createObjectStore("movements", { keyPath: ["transactionId", "ordinal"] });
              movements.createIndex("byDate", "dateKey");
              movements.createIndex("byAccountDate", "accountDateKey");
              movements.createIndex("byTransaction", "transactionId");
            }
          });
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
            else {
              const result = await queryNormalized(db, dateStart, dateEnd, account);
              resultCount = result.metadata.length;
            }
            queryRuns.push(performance.now() - start);
            const aggregateStart = performance.now();
            if (kind === "normalized") {
              const rows = await queryAll(db, "movements");
              const totals = new Map();
              for (const row of rows) {
                const current = totals.get(row.account) || 0;
                totals.set(row.account, current + row.amount);
              }
              if (totals.size !== accountNames.length) throw new Error("Normalized account aggregation omitted an account.");
            } else {
              const rows = await queryAll(db, "transactions");
              const totals = new Map();
              for (const row of rows) for (const entry of row.entries) totals.set(entry.account, (totals.get(entry.account) || 0) + entry.amount);
              if (totals.size !== accountNames.length) throw new Error("Envelope account aggregation omitted an account.");
            }
            aggregateRuns.push(performance.now() - aggregateStart);
          }
          candidates[kind] = {
            writeMs,
            storageUsageDeltaBytes: Math.max(0, after - before),
            accountDateQueryMedianMs: Number(median(queryRuns).toFixed(3)),
            fullAggregationMedianMs: Number(median(aggregateRuns).toFixed(3)),
            accountDateResultCount: resultCount,
            measuredRepetitions: 3
          };
          console.log("LEDGER_INDEXEDDB_PROGRESS " + JSON.stringify({ transactions: count, candidate: kind, writeMs }));
          db.close();
          await remove(name);
        }
        if (candidates.legacy.accountDateResultCount !== candidates.indexed.accountDateResultCount ||
            candidates.legacy.accountDateResultCount !== candidates.normalized.accountDateResultCount) {
          throw new Error("IndexedDB candidates returned different account/date query result counts.");
        }
        output.push({ transactions: count, candidates });
      console.log("LEDGER_INDEXEDDB_PROGRESS " + JSON.stringify({ transactions: count, completed: true }));
      }
      return {
        environment: { userAgent: navigator.userAgent, hardwareConcurrency: navigator.hardwareConcurrency || null },
        methodology: "Real Chromium IndexedDB with synthetic records; 1,000-record write transactions; three query/aggregation repetitions reported as medians; storage estimate is browser-origin quota telemetry and may be approximate. Not physical Android hardware.",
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
