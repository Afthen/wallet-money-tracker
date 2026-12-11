const { chromium } = require("playwright");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };

async function main() {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const target = path.resolve(root, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!target.startsWith(root + path.sep) && target !== path.join(root, "index.html")) {
      response.writeHead(403).end("Forbidden"); return;
    }
    fs.readFile(target, (error, content) => {
      if (error) { response.writeHead(404).end("Not found"); return; }
      response.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream" }).end(content);
    });
  });
  await new Promise(resolve => server.listen(4173, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: true });
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const failures = [];
  page.on("pageerror", error => failures.push(error.message));
  try {
    await page.goto("http://127.0.0.1:4173");
    await page.locator("#totalBalance").waitFor({ state: "visible", timeout: 10000 });
    await page.locator(".bottom-nav [data-screen=\"addScreen\"]").waitFor({ state: "visible", timeout: 10000 });

    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await page.locator("#descriptionInput").fill("E2E opening balance");
    await page.locator("#movementRows .account-input").first().fill("Everyday wallet");
    await page.locator("#movementRows .digital-input").first().fill("100");
    await page.locator('#transactionForm button[type="submit"]').click();
    await page.locator("#recentTransactions").getByText("E2E opening balance").waitFor();
    if (!(await page.locator("#totalBalance").innerText()).includes("100.00")) throw new Error("Initial transaction did not update the total balance.");

    await page.locator('[data-screen="addScreen"]').click();
    await page.locator("#descriptionInput").fill("E2E savings transfer");
    await page.locator("#guidedTransferButton").click();
    await page.locator("#transferSource").fill("Everyday wallet");
    await page.locator("#transferDestination").fill("Savings");
    await page.locator("#transferAmount").fill("25");
    page.once("dialog", dialog => dialog.accept());
    await page.locator("#applyTransferButton").click();
    await page.getByText("Balanced transfer movements added").waitFor();
    if (await page.locator("#movementRows .movement-card").count() !== 2) throw new Error("Guided transfer did not create two movements.");
    await page.locator('#transactionForm button[type="submit"]').click();
    await page.locator("#recentTransactions").getByText("E2E savings transfer").waitFor();
    if (!(await page.locator("#totalBalance").innerText()).includes("100.00")) throw new Error("A balanced transfer changed the overall total.");

    await page.reload();
    await page.locator("#recentTransactions").getByText("E2E savings transfer").waitFor();
    await page.locator('[data-screen="accountsScreen"]').click();
    await page.locator("#allAccounts").getByText("Everyday wallet", { exact: true }).waitFor();
    await page.locator("#allAccounts").getByText("Savings", { exact: true }).waitFor();

    await page.locator("#reconcileButton").click();
    await page.locator("#reconcileDenominations input").first().fill("0");
    for (const input of await page.locator("#reconcileDenominations input").all()) await input.fill("0");
    if (!(await page.locator("#reconcileResult").innerText()).includes("0")) throw new Error("Cash reconciliation did not calculate a zero-cash result.");
    await page.locator("#closeReconcile").click();

    await page.locator('.bottom-nav [data-screen="ledgerScreen"]').click();
    await page.locator("#searchInput").fill("E2E savings transfer");
    const transaction = page.locator("#ledgerTransactions .transaction-item");
    await transaction.waitFor();
    page.once("dialog", dialog => dialog.accept());
    await transaction.locator('[data-delete]').click();
    await page.getByText("Transaction deleted").waitFor();
    await page.locator("#toast .toast-action").click();
    await page.locator("#ledgerTransactions").getByText("E2E savings transfer").waitFor();

    const downloadPromise = page.waitForEvent("download");
    await page.locator("#backupButton").click();
    const download = await downloadPromise;
    const backupPath = path.join(require("node:os").tmpdir(), download.suggestedFilename());
    await download.saveAs(backupPath);
    const backup = JSON.parse(fs.readFileSync(backupPath, "utf8"));
    fs.unlinkSync(backupPath);
    if (backup.app !== "Wallet Money Tracker" || backup.transactions.length !== 2) throw new Error("Exported backup does not contain both saved transactions.");

    if (failures.length) throw new Error("Browser errors: " + failures.join("; "));
    process.stdout.write("PASS: browser end-to-end flow (create, transfer, persistence, reconciliation, delete/undo, backup export).\\n");
  } finally {
    await context.close();
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
