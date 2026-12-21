"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml" };

const openHomeScreen = async page => {
  const dialog = page.locator("#addDialog");
  if (await dialog.evaluate(element => element.open)) {
    const close = page.locator("#closeAddButton");
    if (await close.isVisible()) await close.click();
    else await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }
  if (!(await page.locator("#dashboardScreen").evaluate(element => element.classList.contains("active")))) {
    const activeScreen = await page.locator(".screen.active").getAttribute("id");
    const back = activeScreen ? page.locator("#" + activeScreen + " .back-to-overview") : page.locator(".back-to-overview:visible").first();
    if (!(await back.count())) throw new Error("The current screen has no contextual route back to Overview.");
    await back.click();
    await page.locator("#dashboardScreen.active").waitFor({ state: "visible" });
  }
};
const openHistoryScreen = async page => {
  await openHomeScreen(page);
  await page.locator("#openHistoryButton").click();
};
const openAddDialog = async page => {
  await openHistoryScreen(page);
  await page.locator("#openAddFromHistoryButton").click();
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
      const reserve = await WalletStorage.createPartition("Atomic Reconciliation Reserve", "digital");
      await WalletStorage.saveTransaction({
        id: "unified-reconciliation-opening",
        date: "2026-12-20",
        description: "Synthetic opening balance",
        createdAt: "2026-12-20T00:00:00.000Z",
        entries: [
          { account: wallet.account, displayName: wallet.displayName, counts: [1, 0, 0, 0, 0, 0, 0, 0, 0], digital: 10.25 },
          { account: savings.account, displayName: savings.displayName, counts: Array(9).fill(0), digital: 20 },
          { account: reserve.account, displayName: reserve.displayName, counts: Array(9).fill(0), digital: 5 }
        ]
      });
      return { wallet, savings, reserve };
    });
    await page.reload();
    await page.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    await openPartitionsScreen(page);
    await openAddDialog(page);
    await page.locator("#reconciliationMode").check();
    if (!(await page.locator("#reconciliationMode").isChecked())) {
      throw new Error("The all-partitions action did not activate reconciliation mode in the standard transaction form.");
    }

    const walletRow = page.locator("#movementRows .movement-card").first();
    await walletRow.locator(".account-input").selectOption(seeded.wallet.displayName);
    for (const input of await walletRow.locator("[data-denom]").all()) await input.fill("0");
    await walletRow.locator('[data-denom="1000"]').fill("2");
    await walletRow.locator(".digital-input").fill("9.75");
    const walletPreview = await walletRow.locator(".movement-amount").innerText();
    if (!walletPreview.includes("Expected ₱1,010.25") ||
        !walletPreview.includes("Counted ₱2,009.75") ||
        !walletPreview.includes("Difference: +₱999.50")) {
      throw new Error("The first partition's mixed correction was not previewed from its own recorded and counted balances: " + walletPreview);
    }

    await page.locator("#addMovementButton").click();
    const savingsRow = page.locator("#movementRows .movement-card").nth(1);
    await savingsRow.locator(".account-input").selectOption(seeded.savings.displayName);
    for (const input of await savingsRow.locator("[data-denom]").all()) await input.fill("0");
    await savingsRow.locator(".digital-input").fill("20.00");
    const savingsPreview = await savingsRow.locator(".movement-amount").innerText();
    if (!savingsPreview.includes("Expected ₱20.00") ||
        !savingsPreview.includes("Counted ₱20.00") ||
        !savingsPreview.includes("Difference: ₱0.00")) {
      throw new Error("The matching partition did not remain visible with a zero difference: " + savingsPreview);
    }

    await page.locator("#addMovementButton").click();
    const reserveRow = page.locator("#movementRows .movement-card").nth(2);
    await reserveRow.locator(".account-input").selectOption(seeded.reserve.displayName);
    for (const input of await reserveRow.locator("[data-denom]").all()) await input.fill("0");
    await reserveRow.locator(".digital-input").fill("7.00");
    const reservePreview = await reserveRow.locator(".movement-amount").innerText();
    if (!reservePreview.includes("Expected ₱5.00") ||
        !reservePreview.includes("Counted ₱7.00") ||
        !reservePreview.includes("Difference: +₱2.00")) {
      throw new Error("The third partition's correction was not calculated independently: " + reservePreview);
    }
    await page.locator("#descriptionInput").fill("Balance reconciliation");

    const beforeSave = await page.evaluate(async () => ({
      transactionCount: await WalletStorage.getTransactionCount(),
      summaries: await WalletStorage.getAccountSummaries()
    }));
    if (beforeSave.transactionCount !== 1) {
      throw new Error("Reconciliation preview changed the canonical ledger before the user saved the transaction.");
    }
    await page.evaluate(() => {
      window.__originalSaveTransaction = WalletStorage.saveTransaction;
      WalletStorage.saveTransaction = async () => { throw new Error("Synthetic storage failure"); };
    });
    try {
      await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
      await page.waitForFunction(() => Boolean(document.querySelector("#formError")?.textContent.trim()), null, { timeout: 10000 });
      const failedSaveDraft = await page.evaluate(() => ({
        reconciliation: document.querySelector("#reconciliationMode")?.checked,
        description: document.querySelector("#descriptionInput")?.value,
        rows: [...document.querySelectorAll("#movementRows .movement-card")].map(card => ({
          account: card.querySelector(".account-input")?.value,
          cash: [...card.querySelectorAll("[data-denom]")].map(input => input.value),
          digital: card.querySelector(".digital-input")?.value
        }))
      }));
      if (!failedSaveDraft.reconciliation ||
          failedSaveDraft.description !== "Balance reconciliation" ||
          failedSaveDraft.rows.length !== 3 ||
          Math.round(Number(failedSaveDraft.rows[0].digital) * 100) !== 975 ||
          Math.round(Number(failedSaveDraft.rows[1].digital) * 100) !== 2000 ||
          Math.round(Number(failedSaveDraft.rows[2].digital) * 100) !== 700) {
        throw new Error("A failed reconciliation save discarded or changed the transaction draft: " + JSON.stringify(failedSaveDraft));
      }
    } finally {
      await page.evaluate(() => {
        WalletStorage.saveTransaction = window.__originalSaveTransaction;
        delete window.__originalSaveTransaction;
      });
    }
    if (await page.evaluate(() => WalletStorage.getTransactionCount()) !== 1) {
      throw new Error("A failed reconciliation persistence attempt partially mutated the canonical ledger.");
    }
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.locator("#addDialog").waitFor({ state: "hidden", timeout: 10000 });
    await openHomeScreen(page);
    await page.locator("#dashboardScreen.active").waitFor({ state: "visible", timeout: 10000 });

    const committed = await page.evaluate(async accounts => {
      const transactions = await WalletStorage.getAllTransactions();
      const summaries = await WalletStorage.getAccountSummaries();
      const walletSummary = summaries.find(item => item.account === accounts.wallet);
      const savingsSummary = summaries.find(item => item.account === accounts.savings);
      const reserveSummary = summaries.find(item => item.account === accounts.reserve);
      const correction = transactions.find(item => item.description === "Balance reconciliation");
      const derived = {
        walletCounts: Array(9).fill(0),
        walletDigitalCents: 0,
        savingsCounts: Array(9).fill(0),
        savingsDigitalCents: 0,
        reserveCounts: Array(9).fill(0),
        reserveDigitalCents: 0
      };
      for (const transaction of transactions) {
        for (const entry of transaction.entries || []) {
          const target = entry.account === accounts.wallet
            ? { counts: derived.walletCounts, digital: "walletDigitalCents" }
            : entry.account === accounts.savings
              ? { counts: derived.savingsCounts, digital: "savingsDigitalCents" }
              : entry.account === accounts.reserve
                ? { counts: derived.reserveCounts, digital: "reserveDigitalCents" }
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
        reserveSummary,
        derived,
        specialMetadata: correction ? { type: correction.type, reconciliation: correction.reconciliation } : null
      };
    }, { wallet: seeded.wallet.account, savings: seeded.savings.account, reserve: seeded.reserve.account });

    if (!committed.correction || committed.correction.entries.length !== 2 ||
        !committed.correction.entries.some(entry => entry.account === seeded.wallet.account) ||
        !committed.correction.entries.some(entry => entry.account === seeded.reserve.account) ||
        committed.correction.entries.some(entry => entry.account === seeded.savings.account)) {
      throw new Error("The ordinary transaction must persist only the two non-zero corrections and omit the matching partition.");
    }
    if (committed.correction.type !== undefined || committed.correction.reconciliation !== undefined) {
      throw new Error("The correction transaction still carries special reconciliation metadata.");
    }
    if (committed.walletSummary.counts[0] !== 2 || committed.walletSummary.digitalCents !== 975 ||
        committed.walletSummary.transactionCount !== 2) {
      throw new Error("The wallet summary was not atomically updated through standard transaction persistence.");
    }
    if (committed.savingsSummary.digitalCents !== 2000 || committed.savingsSummary.transactionCount !== 1) {
      throw new Error("A matching partition should remain unchanged and should not receive an empty correction movement.");
    }
    if (committed.reserveSummary.digitalCents !== 700 || committed.reserveSummary.transactionCount !== 2) {
      throw new Error("The non-zero reserve correction was not persisted through the ordinary transaction path.");
    }
    if (JSON.stringify(committed.derived.walletCounts) !== JSON.stringify(committed.walletSummary.counts) ||
        committed.derived.walletDigitalCents !== committed.walletSummary.digitalCents ||
        JSON.stringify(committed.derived.savingsCounts) !== JSON.stringify(committed.savingsSummary.counts) ||
        committed.derived.savingsDigitalCents !== committed.savingsSummary.digitalCents ||
        JSON.stringify(committed.derived.reserveCounts) !== JSON.stringify(committed.reserveSummary.counts) ||
        committed.derived.reserveDigitalCents !== committed.reserveSummary.digitalCents) {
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
        savings: summaries.find(item => item.account === accounts.savings),
        reserve: summaries.find(item => item.account === accounts.reserve)
      };
    }, { wallet: seeded.wallet.account, savings: seeded.savings.account, reserve: seeded.reserve.account });
    if (persisted.transactionCount !== 2 || persisted.correctionEntries !== 2 ||
        persisted.wallet.digitalCents !== 975 || persisted.wallet.counts[0] !== 2 ||
        persisted.savings.digitalCents !== 2000 || persisted.savings.transactionCount !== 1 ||
        persisted.reserve.digitalCents !== 700 || persisted.reserve.transactionCount !== 2) {
      throw new Error("Grouped non-zero correction movements and the matching partition state did not survive a full app reload.");
    }
    if (errors.length) throw new Error("Browser errors: " + errors.join("; "));
    return {
      correctionId: committed.correction.id,
      groupedEntries: committed.correction.entries.length,
      wallet: { counts: committed.walletSummary.counts, digitalCents: committed.walletSummary.digitalCents },
      savings: { counts: committed.savingsSummary.counts, digitalCents: committed.savingsSummary.digitalCents },
      reserve: { counts: committed.reserveSummary.counts, digitalCents: committed.reserveSummary.digitalCents },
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
