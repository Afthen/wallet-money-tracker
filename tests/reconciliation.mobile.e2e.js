"use strict";

const path = require("node:path");
const { chromium } = require("playwright");
const { startDevServer } = require("../scripts/dev-server");

const root = path.resolve(__dirname, "..");
const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];

async function main() {
  const server = await startDevServer({ root, host: "127.0.0.1", port: 0 });
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
      viewport: { width: 390, height: 844 },
      serviceWorkers: "block"
    });
    try {
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      await page.goto(server.url);
      await page.locator("#dashboardScreen h1").waitFor({ state: "visible" });

      const seed = await page.evaluate(async denominationValues => {
        const first = await WalletStorage.createPartition("Mobile Reconciliation One", "mixed");
        const second = await WalletStorage.createPartition("Mobile Reconciliation Two", "physical");
        const record = WalletDomain.createTransactionRecord(
          "mobile-reconciliation-opening",
          WalletDomain.localDateString(),
          "Mobile reconciliation opening balances",
          [
            {
              account: first.account,
              displayName: first.displayName,
              counts: [1, 0, 0, 0, 0, 0, 0, 0, 0],
              digital: 100,
              amount: 1100
            },
            {
              account: second.account,
              displayName: second.displayName,
              counts: [1, 0, 0, 0, 0, 0, 0, 0, 0],
              digital: 0,
              amount: 1000
            }
          ],
          new Date().toISOString(),
          denominationValues
        );
        await WalletStorage.saveTransaction(record);
        return { first: first.displayName, second: second.displayName };
      }, denominations);

      await page.reload();
      await page.locator("#dashboardScreen.active").waitFor({ state: "visible" });
      await page.locator("#openHistoryButton").click();
      await page.locator("#openAddFromHistoryButton").click();
      if (!(await page.locator("#descriptionInput").evaluate(input => input.required))) {
        throw new Error("Ordinary transaction descriptions must remain required before reconciliation is enabled.");
      }
      await page.locator("#reconciliationMode").check();
      if (await page.locator("#descriptionInput").evaluate(input => input.required)) {
        throw new Error("Reconciliation mode must allow its submit handler to supply the default description.");
      }

      const rows = page.locator("#movementRows .movement-card");
      const firstRow = rows.nth(0);
      await firstRow.locator(".account-input").selectOption(seed.first);
      for (const input of await firstRow.locator("[data-denom]").all()) await input.fill("0");
      await firstRow.locator('[data-denom="1000"]').fill("2");
      await firstRow.locator(".digital-input").fill("100.00");

      await page.locator("#addMovementButton").click();
      const secondRow = rows.nth(1);
      await secondRow.locator(".account-input").selectOption(seed.second);
      for (const input of await secondRow.locator("[data-denom]").all()) await input.fill("0");
      await secondRow.locator('[data-denom="1000"]').fill("2");
      await secondRow.locator(".digital-input").fill("0");

      const firstPreview = await firstRow.locator(".movement-amount").innerText();
      const secondPreview = await secondRow.locator(".movement-amount").innerText();
      if (!firstPreview.includes("Expected ₱1,100.00") ||
          !firstPreview.includes("Counted ₱2,100.00") ||
          !secondPreview.includes("Expected ₱1,000.00") ||
          !secondPreview.includes("Counted ₱2,000.00")) {
        throw new Error("Mobile Chromium did not calculate both counted partition balances correctly: " +
          JSON.stringify({ firstPreview, secondPreview }));
      }

      await page.locator("#transactionSubmit").click();
      await page.waitForFunction(async () =>
        (await WalletStorage.getAllTransactions()).some(item => item.description === "Balance reconciliation")
      );
      const afterApply = await page.evaluate(async () => {
        const summaries = await WalletStorage.getAccountSummaries();
        const byAccount = new Map(summaries.map(summary => [summary.account, summary]));
        const record = (await WalletStorage.getAllTransactions()).find(item => item.description === "Balance reconciliation");
        return {
          first: byAccount.get("mobile reconciliation one") ? {
            counts: byAccount.get("mobile reconciliation one").counts,
            digitalCents: byAccount.get("mobile reconciliation one").digitalCents
          } : null,
          second: byAccount.get("mobile reconciliation two") ? {
            counts: byAccount.get("mobile reconciliation two").counts,
            digitalCents: byAccount.get("mobile reconciliation two").digitalCents
          } : null,
          entries: record?.entries.map(entry => ({
            account: entry.account,
            counts: entry.counts,
            digital: entry.digital,
            amount: entry.amount
          })) ?? []
        };
      });
      if (!afterApply.first || afterApply.first.counts[0] !== 2 || afterApply.first.digitalCents !== 10000 ||
          !afterApply.second || afterApply.second.counts[0] !== 2 || afterApply.second.digitalCents !== 0 ||
          afterApply.entries.length !== 2 ||
          new Set(afterApply.entries.map(entry => entry.account)).size !== 2) {
        throw new Error("Mobile Chromium apply did not persist both partition corrections and counted balances: " +
          JSON.stringify(afterApply));
      }

      await page.reload();
      await page.locator("#dashboardScreen.active").waitFor({ state: "visible" });
      const afterReload = await page.evaluate(async () => {
        const summaries = await WalletStorage.getAccountSummaries();
        const byAccount = new Map(summaries.map(summary => [summary.account, summary]));
        return {
          first: byAccount.get("mobile reconciliation one") ? {
            counts: byAccount.get("mobile reconciliation one").counts,
            digitalCents: byAccount.get("mobile reconciliation one").digitalCents
          } : null,
          second: byAccount.get("mobile reconciliation two") ? {
            counts: byAccount.get("mobile reconciliation two").counts,
            digitalCents: byAccount.get("mobile reconciliation two").digitalCents
          } : null
        };
      });
      if (JSON.stringify(afterReload) !== JSON.stringify({
        first: afterApply.first,
        second: afterApply.second
      })) {
        throw new Error("Mobile Chromium reconciliation balances did not survive reload: " +
          JSON.stringify({ afterApply, afterReload }));
      }
      if (pageErrors.length) throw new Error("Mobile Chromium reported page errors: " + pageErrors.join("; "));
      process.stdout.write("PASS: mobile Chromium multi-partition reconciliation apply and reload persistence.\n");
    } finally {
      await context.close();
    }
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
