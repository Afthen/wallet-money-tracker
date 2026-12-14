const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { firefox } = require("playwright");

const root = path.resolve(__dirname, "..");
const types = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml"
};

async function verifyPartitionManagementFlows(browser, baseUrl) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(baseUrl);
    await page.locator("#totalBalance").waitFor({ state: "visible", timeout: 10000 });
    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await page.locator("#movementRows .account-input").first().fill("Digital Wallet");
    await page.locator("#movementRows .partition-type-input").first().selectOption("digital");
    await page.locator("#movementRows .digital-input").first().fill("125.50");
    await page.locator("#descriptionInput").fill("Synthetic digital opening balance");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("125.50"), null, { timeout: 10000 });
    const initialRegistry = await page.evaluate(() => WalletStorage.getPartitions());
    const digital = initialRegistry.find(item => item.displayName === "Digital Wallet");
    if (!digital || digital.type !== "digital" || digital.isHidden !== false) {
      throw new Error("A new digital partition was not persisted before its first movement.");
    }
    if (!(await page.locator("#movementRows .partition-type-input").first().isDisabled())) {
      throw new Error("Existing partition type selection must be locked to its registry value.");
    }

    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await page.locator("#movementRows .account-input").first().waitFor({ state: "visible", timeout: 10000 });
    await page.locator('#movementRows [data-denom="1"]').first().evaluate(input => { input.value = "1"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.locator("#movementRows .digital-input").first().fill("0");
    await page.locator("#descriptionInput").fill("Rejected incompatible cash movement");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#formError")?.textContent.includes("Digital partitions cannot contain physical cash movements"), null, { timeout: 10000 });
    const afterRejectedMovement = await page.evaluate(() => WalletStorage.getTransactionCount());
    if (afterRejectedMovement !== 1) throw new Error("An incompatible movement changed the ledger.");

    await page.locator('.bottom-nav [data-screen="dashboardScreen"]').click();
    await page.locator('#accountGrid [data-open-partition="Digital Wallet"]').click();
    await page.locator("#partitionReconcileButton").click();
    await page.locator("#reconcileDialog").waitFor({ state: "visible" });
    await page.locator("#reconcileDigitalCount").fill("125.50");
    await page.waitForFunction(() => document.querySelector("#reconcileResult")?.textContent.includes("Balanced"), null, { timeout: 10000 });
    await page.locator("#reconcileDigitalCount").fill("125.51");
    await page.waitForFunction(() => document.querySelector("#reconcileResult")?.textContent.includes("Over by ₱0.01"), null, { timeout: 10000 });
    await page.locator("#reconcileDigitalCount").fill("125.501");
    await page.waitForFunction(() => document.querySelector("#reconcileResult")?.textContent.includes("whole cents"), null, { timeout: 10000 });
    await page.locator("#closeReconcile").click();
    await page.locator("#backToPartitions").click();
    await page.locator("#managePartitionsButton").click();
    const digitalRow = page.locator(".partition-manager-row").filter({ hasText: "Digital Wallet" });
    await digitalRow.locator("[data-toggle-partition-hidden]").click();
    await page.waitForFunction(() => document.querySelector("#allAccounts .hidden-partitions")?.textContent.includes("Digital Wallet"), null, { timeout: 10000 });
    if (!(await page.locator("#accountNameList option[value='Digital Wallet']").count())) {
      throw new Error("A hidden partition disappeared from movement/history discovery.");
    }
    if (await page.locator('#accountGrid [data-open-partition="Digital Wallet"]').count()) {
      throw new Error("A hidden partition remained in the active overview.");
    }
    await digitalRow.locator("[data-toggle-partition-hidden]").click();
    await page.waitForFunction(() => Boolean(document.querySelector('#accountGrid [data-open-partition="Digital Wallet"]')), null, { timeout: 10000 });
    await digitalRow.locator("[data-toggle-partition-hidden]").click();
    await page.waitForFunction(() => document.querySelector("#allAccounts .hidden-partitions")?.textContent.includes("Digital Wallet"), null, { timeout: 10000 });
    const hiddenTotal = await page.locator("#totalBalance").textContent();
    if (!hiddenTotal.includes("125.50")) throw new Error("Hiding a partition changed the wallet aggregate.");
    await page.locator("#closePartitionManager").click();
    await page.locator('.bottom-nav [data-screen="ledgerScreen"]').click();
    const hiddenAccountKey = await page.evaluate(() => WalletDomain.canonicalPartitionKey("Digital Wallet"));
    if (!(await page.locator('#accountFilters [data-account="' + hiddenAccountKey + '"]').count())) {
      throw new Error("A hidden partition disappeared from the history filters.");
    }
    await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();

    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await page.locator("#movementRows .account-input").first().fill("Digital Wallet");
    await page.locator("#movementRows .digital-input").first().fill("1.00");
    await page.locator("#descriptionInput").fill("Synthetic hidden partition reactivation");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    try {
      await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("126.50"), null, { timeout: 10000 });
    } catch {
      const state = await page.evaluate(async () => ({
        activeScreen: document.querySelector(".screen.active")?.id,
        totalBalance: document.querySelector("#totalBalance")?.textContent,
        formError: document.querySelector("#formError")?.textContent,
        description: document.querySelector("#descriptionInput")?.value,
        date: document.querySelector("#dateInput")?.value,
        movements: [...document.querySelectorAll("#movementRows .movement-card")].map(card => ({
          account: card.querySelector(".account-input")?.value,
          digital: card.querySelector(".digital-input")?.value,
          type: card.querySelector(".partition-type-input")?.value,
          typeDisabled: card.querySelector(".partition-type-input")?.disabled
        })),
        partitions: await WalletStorage.getPartitions(),
        transactionCount: await WalletStorage.getTransactionCount()
      }));
      throw new Error("Hidden partition reactivation did not update the balance: " + JSON.stringify(state));
    }
    await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
    await page.waitForFunction(() => document.querySelector("#allAccounts .hidden-partitions")?.textContent.includes("Digital Wallet"), null, { timeout: 10000 });
    if (await page.locator('#accountGrid [data-open-partition="Digital Wallet"]').count()) {
      throw new Error("A hidden partition became visible after reactivation.");
    }
    await page.locator("#managePartitionsButton").click();
    const reactivatedRow = page.locator(".partition-manager-row").filter({ hasText: "Digital Wallet" });
    await reactivatedRow.locator("[data-partition-type]").selectOption("physical");
    await page.waitForFunction(() => document.querySelector("#partitionManagerError")?.textContent.includes("exclude a non-zero"), null, { timeout: 10000 });
    if (await reactivatedRow.locator("[data-partition-type]").inputValue() !== "digital") {
      throw new Error("A restrictive partition type change was not rolled back.");
    }

    await page.locator("#newPartitionName").fill("Mixed Wallet");
    await page.locator("#newPartitionType").selectOption("mixed");
    await page.locator("#createPartitionButton").click();
    await page.waitForFunction(() => [...document.querySelectorAll(".partition-manager-row")].some(row => row.textContent.includes("Mixed Wallet")), null, { timeout: 10000 });
    await page.locator("#closePartitionManager").click();
    if (!(await page.locator('#accountGrid [data-open-partition="Mixed Wallet"]').count())) {
      throw new Error("An explicitly created empty partition was not visible before its first movement.");
    }
    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await page.locator("#movementRows .account-input").first().fill("Mixed Wallet");
    await page.locator("#movementRows [data-denom=" + '"1"' + "]").first().fill("1");
    await page.locator("#movementRows .digital-input").first().fill("5.50");
    await page.locator("#descriptionInput").fill("Synthetic mixed movement");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("133.00"), null, { timeout: 10000 });

    await page.locator('.bottom-nav [data-screen="dashboardScreen"]').click();
    await page.locator('#accountGrid [data-open-partition="Mixed Wallet"]').click();
    await page.locator("#partitionReconcileButton").click();
    await page.locator("#reconcileDialog").waitFor({ state: "visible" });
    if (await page.locator("#reconcileCashSection").isHidden() || await page.locator("#reconcileDigitalSection").isHidden()) {
      throw new Error("Mixed reconciliation must expose both cash and digital counts.");
    }
    await page.locator("#reconcileDenominations [data-count-denom]").evaluateAll(inputs => {
      inputs.forEach(input => { input.value = "0"; });
      inputs.forEach(input => input.dispatchEvent(new Event("input", { bubbles: true })));
    });
    await page.locator('#reconcileDenominations [data-count-denom="1"]').fill("1");
    await page.locator("#reconcileDigitalCount").fill("5.50");
    await page.waitForFunction(() => {
      const text = document.querySelector("#reconcileResult")?.textContent || "";
      return text.includes("Ledger cash") && text.includes("Ledger digital") && (text.match(/Balanced/g) || []).length >= 2;
    }, null, { timeout: 10000 });

    const finalState = await page.evaluate(async () => ({
      transactionCount: await WalletStorage.getTransactionCount(),
      partitions: await WalletStorage.getPartitions()
    }));
    if (finalState.transactionCount !== 3 ||
        finalState.partitions.find(item => item.displayName === "Digital Wallet")?.isHidden !== true ||
        finalState.partitions.find(item => item.displayName === "Mixed Wallet")?.type !== "mixed") {
      throw new Error("Partition lifecycle changed ledger identity, hidden state, or explicit type metadata.");
    }
    if (errors.length) throw new Error("Partition management produced browser errors: " + errors.join("; "));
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
      if (error) {
        response.writeHead(404).end("Not found");
        return;
      }
      response.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream" }).end(content);
    });
  });
  await new Promise(resolve => server.listen(4174, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await firefox.launch({ headless: true });
    await verifyPartitionManagementFlows(browser, "http://127.0.0.1:4174");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
