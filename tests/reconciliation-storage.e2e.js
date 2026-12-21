"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml" };

const openHomeScreen = async page => page.locator('.bottom-nav [data-screen="dashboardScreen"]').click();
const openHistoryScreen = async page => {
  await openHomeScreen(page);
  await page.locator("#openHistoryButton").click();
};
const openPartitionsScreen = async page => {
  await openHomeScreen(page);
  await page.locator("#openAllPartitionsButton").click();
};

async function verifyUnifiedReconciliation(browser, baseUrl) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(baseUrl);
    await page.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    await page.waitForFunction(() => typeof window.WalletStorage?.getAllTransactions === "function", null, { timeout: 10000 });
    const seeded = await page.evaluate(async () => {
      const wallet = await WalletStorage.createPartition("Atomic Reconciliation Wallet", "mixed");
      const savings = await WalletStorage.createPartition("Atomic Reconciliation Savings", "digital");
      await WalletStorage.saveTransaction({
        id: "unified-reconciliation-opening",
        date: "2026-12-20",
        description: "Synthetic opening balance",
        createdAt: "2026-12-20T00:00:00.000Z",
        entries: [
          { account: wallet.account, displayName: wallet.displayName, counts: [1, 0, 0, 0, 0, 0, 0, 0, 0], digital: 10.25 },
          { account: savings.account, displayName: savings.displayName, counts: Array(9).fill(0), digital: 20 }
        ]
      });
      return { wallet, savings };
    });
    await page.reload();
    await page.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    await openPartitionsScreen(page);
    await page.locator("#reconcileButton").click();
    if (await page.locator("#reconciliationPanel").isVisible() !== true) {
      throw new Error("The inline reconciliation panel did not open from the Accounts screen.");
    }

    await page.locator("#reconcileAccount").selectOption(seeded.wallet.account);
    const walletCounts = await page.locator("#reconcileDenominations input").all();
    for (const input of walletCounts) await input.fill("0");
    await walletCounts[0].fill("2");
    await page.locator("#reconcileDigitalCount").fill("9.75");
    if (!(await page.locator("#reconcileResult").innerText()).includes("Adjustment +₱999.50")) {
      throw new Error("The mixed wallet correction preview did not preserve cash and exact-cent digital differences.");
    }
    await page.locator('#reconcileResult [data-reconciliation-action="add"]').click();

    await page.locator("#reconcileAccount").selectOption(seeded.savings.account);
    await page.locator("#reconcileDigitalCount").fill("25.00");
    if (!(await page.locator("#reconcileResult").innerText()).includes("Adjustment +₱5.00")) {
      throw new Error("The second partition correction was not calculated against its own recorded balance.");
    }
    await page.locator('#reconcileResult [data-reconciliation-action="add"]').click();

    const correctionRows = page.locator("#movementRows [data-reconciliation-account]");
    if (await correctionRows.count() !== 2) {
      throw new Error("Corrections for two partitions were not grouped in one transaction draft.");
    }
    if ((await page.locator("#descriptionInput").inputValue()) !== "Balance reconciliation") {
      throw new Error("The standard transaction description was not set for the grouped correction.");
    }
    await page.locator('#transactionForm button[type="submit"]').click();
    await page.locator("#dashboardScreen.active").waitFor({ state: "visible", timeout: 10000 });

    const committed = await page.evaluate(async accounts => {
      const transactions = await WalletStorage.getAllTransactions();
      const walletSummary = (await WalletStorage.getAccountSummaries()).find(item => item.account === accounts.wallet);
      const savingsSummary = (await WalletStorage.getAccountSummaries()).find(item => item.account === accounts.savings);
      const correction = transactions.find(item => item.description === "Balance reconciliation");
      const derived = {
        walletCounts: Array(9).fill(0),
        walletDigitalCents: 0,
        savingsCounts: Array(9).fill(0),
        savingsDigitalCents: 0
      };
      for (const transaction of transactions) {
        for (const entry of transaction.entries || []) {
          const target = entry.account === accounts.wallet
            ? { counts: derived.walletCounts, digital: "walletDigitalCents" }
            : entry.account === accounts.savings
              ? { counts: derived.savingsCounts, digital: "savingsDigitalCents" }
              : null;
          if (!target) continue;
          (entry.counts || []).forEach((count, index) => { target.counts[index] += Number(count || 0); });
          derived[target.digital] += Math.round(Number(entry.digital || 0) * 100);
        }
      }
      return {
        transactionCount: transactions.length,
        correction,
        walletSummary,
        savingsSummary,
        derived,
        specialMetadata: correction ? { type: correction.type, reconciliation: correction.reconciliation } : null
      };
    }, { wallet: seeded.wallet.account, savings: seeded.savings.account });

    if (!committed.correction || committed.correction.entries.length !== 2) {
      throw new Error("The standard transaction save did not persist both partition corrections in one ledger record.");
    }
    if (committed.correction.type !== undefined || committed.correction.reconciliation !== undefined) {
      throw new Error("The correction transaction still carries special reconciliation metadata.");
    }
    if (committed.walletSummary.counts[0] !== 2 || committed.walletSummary.digitalCents !== 975 ||
        committed.walletSummary.transactionCount !== 2) {
      throw new Error("The wallet summary was not atomically updated through standard transaction persistence.");
    }
    if (committed.savingsSummary.digitalCents !== 2500 || committed.savingsSummary.transactionCount !== 2) {
      throw new Error("The savings summary was not atomically updated through standard transaction persistence.");
    }
    if (JSON.stringify(committed.derived.walletCounts) !== JSON.stringify(committed.walletSummary.counts) ||
        committed.derived.walletDigitalCents !== committed.walletSummary.digitalCents ||
        JSON.stringify(committed.derived.savingsCounts) !== JSON.stringify(committed.savingsSummary.counts) ||
        committed.derived.savingsDigitalCents !== committed.savingsSummary.digitalCents) {
      throw new Error("Derived account summaries do not equal the canonical transaction ledger.");
    }

    await page.reload();
    await page.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    const persisted = await page.evaluate(async accounts => {
      const transactions = await WalletStorage.getAllTransactions();
      const summaries = await WalletStorage.getAccountSummaries();
      const correction = transactions.find(item => item.description === "Balance reconciliation");
      return {
        transactionCount: transactions.length,
        correctionEntries: correction?.entries?.length,
        wallet: summaries.find(item => item.account === accounts.wallet),
        savings: summaries.find(item => item.account === accounts.savings)
      };
    }, { wallet: seeded.wallet.account, savings: seeded.savings.account });
    if (persisted.transactionCount !== 2 || persisted.correctionEntries !== 2 ||
        persisted.wallet.digitalCents !== 975 || persisted.wallet.counts[0] !== 2 ||
        persisted.savings.digitalCents !== 2500) {
      throw new Error("Grouped correction movements did not survive a full app reload.");
    }
    if (errors.length) throw new Error("Browser errors: " + errors.join("; "));
    return {
      correctionId: committed.correction.id,
      groupedEntries: committed.correction.entries.length,
      wallet: { counts: committed.walletSummary.counts, digitalCents: committed.walletSummary.digitalCents },
      savings: { counts: committed.savingsSummary.counts, digitalCents: committed.savingsSummary.digitalCents },
      persisted
    };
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
    const result = await verifyUnifiedReconciliation(browser, "http://127.0.0.1:4175");
    process.stdout.write(JSON.stringify(result) + "\n");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
