"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml" };

async function verifyReconciliationStorage(browser, baseUrl) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(baseUrl);
    await page.locator("#totalBalance").waitFor({ state: "visible", timeout: 10000 });
    await page.waitForFunction(() => typeof window.WalletStorage?.getAllTransactions === "function", null, { timeout: 10000 });
    const result = await page.evaluate(async () => {
      const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
      const partition = await WalletStorage.createPartition("Atomic Reconciliation Test", "mixed");
      const originalCounts = [1, 0, 0, 0, 0, 0, 0, 0, 0];
      await WalletStorage.saveTransaction({
        id: "reconciliation-storage-opening",
        date: "2026-12-19",
        description: "Synthetic opening balance",
        createdAt: "2026-12-19T00:00:00.000Z",
        entries: [{ account: partition.account, displayName: partition.displayName, counts: originalCounts, digital: 10.25 }]
      });
      const originalSummary = (await WalletStorage.getAccountSummaries()).find(item => item.account === partition.account);
      const expected = {
        account: partition.account,
        displayName: partition.displayName,
        partitionType: partition.type,
        counts: [...originalSummary.counts],
        digitalCents: originalSummary.digitalCents
      };
      const input = {
        operationId: "e2e-adjustment-001",
        expected,
        countedCounts: [2, 0, 0, 0, 0, 0, 0, 0, 0],
        countedDigitalCents: 975,
        date: "2026-12-19",
        createdAt: "2026-12-19T00:01:00.000Z"
      };
      const applied = await WalletStorage.applyReconciliation(input);
      if (applied.status !== "applied") throw new Error("First reconciliation must apply exactly once.");
      const after = (await WalletStorage.getAccountSummaries()).find(item => item.account === partition.account);
      if (after.counts[0] !== 2 || after.digitalCents !== 975 || after.transactionCount !== 2) {
        throw new Error("Reconciliation did not update denomination and digital summaries atomically.");
      }
      const retry = await WalletStorage.applyReconciliation({ ...input, createdAt: "2026-12-19T00:02:00.000Z" });
      if (retry.status !== "already_applied") throw new Error("An exact retry must be idempotent.");
      let conflictingRetryRejected = false;
      try {
        await WalletStorage.applyReconciliation({ ...input, countedCounts: [3, 0, 0, 0, 0, 0, 0, 0, 0] });
      } catch (error) {
        conflictingRetryRejected = /different payload/.test(error.message);
      }
      if (!conflictingRetryRejected) throw new Error("Reusing an operation ID with a different payload must fail.");
      let staleSnapshotRejected = false;
      try {
        await WalletStorage.applyReconciliation({ ...input, operationId: "e2e-stale-001" });
      } catch (error) {
        staleSnapshotRejected = /changed after this count/.test(error.message);
      }
      if (!staleSnapshotRejected) throw new Error("A stale snapshot must be rejected.");
      const afterRejectedRetries = (await WalletStorage.getAccountSummaries()).find(item => item.account === partition.account);
      if (afterRejectedRetries.counts[0] !== 2 || afterRejectedRetries.digitalCents !== 975 || afterRejectedRetries.transactionCount !== 2) {
        throw new Error("A rejected retry or stale snapshot changed the ledger.");
      }
      const invalidInputs = [
        { ...input, operationId: "e2e-invalid-negative-count", countedCounts: [-1, 0, 0, 0, 0, 0, 0, 0, 0] },
        { ...input, operationId: "e2e-invalid-fractional-cent", countedDigitalCents: 9.75 },
        { ...input, operationId: "e2e-invalid-unsafe-cent", countedDigitalCents: Number.MAX_SAFE_INTEGER + 1 },
        { ...input, operationId: "e2e-invalid-partition-media", expected: { ...expected, partitionType: "physical" } }
      ];
      for (const invalid of invalidInputs) {
        let rejected = false;
        try { await WalletStorage.applyReconciliation(invalid); }
        catch { rejected = true; }
        if (!rejected) throw new Error("Invalid reconciliation input was accepted: " + invalid.operationId);
      }
      const afterInvalidInputs = (await WalletStorage.getAccountSummaries()).find(item => item.account === partition.account);
      if (afterInvalidInputs.counts[0] !== 2 || afterInvalidInputs.digitalCents !== 975 ||
          afterInvalidInputs.transactionCount !== 2) {
        throw new Error("Invalid reconciliation input changed the ledger.");
      }
      const zeroVariance = await WalletStorage.applyReconciliation({
        operationId: "e2e-zero-variance",
        expected: { ...expected, counts: [2, 0, 0, 0, 0, 0, 0, 0, 0], digitalCents: 975 },
        countedCounts: [2, 0, 0, 0, 0, 0, 0, 0, 0],
        countedDigitalCents: 975,
        date: "2026-12-19",
        createdAt: "2026-12-19T00:03:00.000Z"
      });
      if (zeroVariance.status !== "applied") throw new Error("A zero-variance confirmation must remain a recorded reconciliation event.");
      const concurrentExpected = { ...expected, counts: [2, 0, 0, 0, 0, 0, 0, 0, 0], digitalCents: 975 };
      const concurrentInput = {
        operationId: "e2e-concurrent-001",
        expected: concurrentExpected,
        countedCounts: [3, 0, 0, 0, 0, 0, 0, 0, 0],
        countedDigitalCents: 975,
        date: "2026-12-19",
        createdAt: "2026-12-19T00:04:00.000Z"
      };
      const concurrent = await Promise.all([
        WalletStorage.applyReconciliation(concurrentInput),
        WalletStorage.applyReconciliation(concurrentInput)
      ]);
      if (concurrent.filter(item => item.status === "applied").length !== 1 ||
          concurrent.filter(item => item.status === "already_applied").length !== 1) {
        throw new Error("Concurrent retries must commit one adjustment and return one idempotent result.");
      }
      const transactions = await WalletStorage.getAllTransactions();
      const reconciliationRecords = transactions.filter(item => item.type === "reconciliation");
      const finalSummary = (await WalletStorage.getAccountSummaries()).find(item => item.account === partition.account);
      const ledgerCounts = Array(9).fill(0);
      let ledgerDigitalCents = 0;
      for (const transaction of transactions) {
        for (const entry of transaction.entries || []) {
          if (entry.account !== partition.account) continue;
          entry.counts.forEach((count, index) => { ledgerCounts[index] += count; });
          ledgerDigitalCents += Math.round(Number(entry.digital || 0) * 100);
        }
      }
      if (JSON.stringify(ledgerCounts) !== JSON.stringify(finalSummary.counts) || ledgerDigitalCents !== finalSummary.digitalCents) {
        throw new Error("Derived summaries do not equal the transaction ledger.");
      }
      return {
        partition: partition.account,
        adjustmentStatuses: [applied.status, retry.status, zeroVariance.status, ...concurrent.map(item => item.status)],
        reconciliationCount: reconciliationRecords.length,
        finalCounts: finalSummary.counts,
        finalDigitalCents: finalSummary.digitalCents,
        ledgerSummaryConsistent: true,
        denominations
      };
    });
    await page.reload();
    await page.locator("#totalBalance").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    const persisted = await page.evaluate(async account => {
      const summary = (await WalletStorage.getAccountSummaries()).find(item => item.account === account);
      const transactions = await WalletStorage.getAllTransactions();
      return {
        counts: summary?.counts,
        digitalCents: summary?.digitalCents,
        reconciliationIds: transactions.filter(item => item.type === "reconciliation").map(item => item.reconciliation?.operationId).sort()
      };
    }, result.partition);
    if (JSON.stringify(persisted.counts) !== JSON.stringify(result.finalCounts) ||
        persisted.digitalCents !== result.finalDigitalCents ||
        persisted.reconciliationIds.length !== result.reconciliationCount) {
      throw new Error("Confirmed reconciliation adjustments did not survive reload.");
    }
    if (errors.length) throw new Error("Browser errors: " + errors.join("; "));
    return { ...result, persisted };
  } finally {
    await context.close();
  }
}

async function main() {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const target = path.resolve(root, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!target.startsWith(root + path.sep) && target !== path.join(root, "index.html")) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    fs.readFile(target, (error, content) => {
      if (error) { response.writeHead(404).end("Not found"); return; }
      response.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream" }).end(content);
    });
  });
  await new Promise(resolve => server.listen(4175, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const result = await verifyReconciliationStorage(browser, "http://127.0.0.1:4175");
    process.stdout.write(JSON.stringify(result) + "\n");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
