"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { startDevServer } = require("../dev-server");

const root = path.resolve(__dirname, "../..");
const output = path.join(root, "artifacts", "ui-quality", "accessibility.json");

const openHomeScreen = async page => {
  const dialog = page.locator("#addDialog");
  if (await dialog.evaluate(element => element.open)) {
    const close = page.locator("#closeAddButton");
    if (await close.isVisible()) {
      await close.click().catch(() => {});
      await dialog.waitFor({ state: "hidden", timeout: 5000 }).catch(async () => {
        if (await dialog.evaluate(element => element.open)) await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      });
    } else {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    }
  }
  const activeScreen = await page.locator("body").getAttribute("data-active-screen") || await page.locator(".screen.active").first().getAttribute("id");
  if (activeScreen !== "dashboardScreen") {
    const back = activeScreen ? page.locator("#" + activeScreen + " .back-to-overview") : page.locator(".back-to-overview:visible").first();
    if (await back.count()) await back.click();
    else if (activeScreen === "addScreen") await page.goBack();
    else throw new Error("The current screen has no contextual route back to Overview: " + activeScreen);
    await page.waitForFunction(() => document.body.dataset.activeScreen === "dashboardScreen");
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

async function main() {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const server = await startDevServer({ root, host: "localhost", port: 0 });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    locale: "en-PH",
    timezoneId: "Asia/Manila",
    colorScheme: "light",
    reducedMotion: "reduce"
  });
  const page = await context.newPage();
  const report = { commit: process.env.UI_QUALITY_SHA || process.env.GITHUB_SHA || null, scans: [], blockingViolations: [], advisoryViolations: [] };
  const scan = async name => {
    const result = await page.evaluate(async () => window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }
    }));
    const record = {
      state: name,
      violations: result.violations.map(item => ({
        id: item.id,
        impact: item.impact,
        help: item.help,
        helpUrl: item.helpUrl,
        nodes: item.nodes.map(node => ({ target: node.target, summary: node.failureSummary }))
      }))
    };
    report.scans.push(record);
    for (const violation of record.violations) {
      const target = ["critical", "serious"].includes(violation.impact)
        ? report.blockingViolations : report.advisoryViolations;
      target.push({ state: name, ...violation });
    }
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
  };

  try {
    await page.goto(server.url, { waitUntil: "networkidle" });
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached" });
    await page.locator("#accountGrid .empty-state-action").waitFor({ state: "visible" });
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    await scan("dashboard-empty");

    await openAddDialog(page);
    await scan("add-empty");
    await openHistoryScreen(page);
    await scan("activity-empty");
    await openPartitionsScreen(page);
    await scan("partitions-empty");
    await page.locator("#managePartitionsButton").click();
    await page.locator("#partitionManagerDialog[open]").waitFor();
    await page.locator("#newPartitionName").fill("Accessibility wallet");
    await page.locator("#newPartitionType").selectOption("digital");
    await page.locator("#createPartitionButton").click();
    await page.locator('#partitionManagerList').getByText("Accessibility wallet").waitFor({ state: "visible" });
    await scan("partition-manager-populated");
    await page.locator("#closePartitionManager").click();

    await openAddDialog(page);
    await page.locator("#descriptionInput").fill("Accessibility test transaction");
    const currentDate = new Date();
    await page.locator("#dateInput").fill([currentDate.getFullYear(), String(currentDate.getMonth() + 1).padStart(2, "0"), String(currentDate.getDate()).padStart(2, "0")].join("-"));
    const movement = page.locator("#movementRows .movement-card").first();
    await movement.locator(".account-input").selectOption({ label: "Accessibility wallet" });
    await movement.locator(".digital-input").fill("100");
    await page.locator('#transactionForm button[type="submit"]').click();
    await page.locator("#toast").waitFor({ state: "visible" }).catch(() => {});
    await openHomeScreen(page);
    await scan("dashboard-populated");

    await openPartitionsScreen(page);
    await page.locator('#allAccounts [data-open-partition="Accessibility wallet"]').click();
    await page.locator("#partitionDetailScreen.active").waitFor();
    await scan("partition-detail");
    await openAddDialog(page);
    const reconciliationToggle = page.locator("#reconciliationMode");
    await reconciliationToggle.waitFor({ state: "visible" });
    await reconciliationToggle.check();
    await page.locator("#movementRows .account-input").first().selectOption({ label: "Accessibility wallet" });
    if (!(await reconciliationToggle.isChecked())) {
      throw new Error("Partition reconciliation did not activate the shared transaction form.");
    }
    const reconciliationRow = page.locator("#movementRows .movement-card").first();
    if (await reconciliationRow.locator(".account-input").inputValue() !== "Accessibility wallet") {
      throw new Error("Partition reconciliation did not retain the selected partition in the shared movement editor.");
    }
    await scan("transaction-form-reconciliation-mode");
    await reconciliationToggle.uncheck();
    if (await reconciliationToggle.isChecked() ||
        await page.locator("#movementRows .movement-card").count() !== 1) {
      throw new Error("Disabling reconciliation must preserve the existing transaction draft row.");
    }

    await openHistoryScreen(page);
    await page.locator("#ledgerTransactions .transaction-item").first().waitFor({ state: "visible" });
    await page.locator("#ledgerTransactions .transaction-breakdown summary").first().waitFor({ state: "visible" });
    await scan("activity-populated");
    await page.locator("#ledgerTransactions .transaction-breakdown summary").first().click();
    await page.locator("#ledgerTransactions [data-edit]").first().click();
    await page.locator("#editDialog[open]").waitFor();
    await scan("transaction-edit-dialog");

    for (let choice = 1; choice <= 4; choice++) {
      await page.goto(new URL("design/round-2/choice-" + choice + ".html", server.url).toString(), { waitUntil: "networkidle" });
      await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
      await scan("choice-" + choice + "-home");
      await page.locator("[data-screen=activity]").click();
      await scan("choice-" + choice + "-activity");
      await page.locator("[data-screen=partitions]").click();
      await scan("choice-" + choice + "-partitions");
      await page.locator("[data-screen=home]").click();
      await page.locator('[data-screen="add"]:visible, [data-go="add"]:visible').first().click();
      await page.locator("#digital").fill("0");
      const readTotal = async () => Number((await page.locator("#entry-total").textContent()).replace(/[^0-9.-]/g, ""));
      for (const denomination of [1000, 500, 200, 100, 50, 20, 10, 5, 1]) {
        const increment = page.locator('[data-step="1"][data-denom="' + denomination + '"]');
        const decrement = page.locator('[data-step="-1"][data-denom="' + denomination + '"]');
        const count = page.locator('[data-count="' + denomination + '"]');
        if (!(await increment.getAttribute("aria-label")) || !(await decrement.getAttribute("aria-label"))) {
          throw new Error("Choice " + choice + " denomination " + denomination + " has an unlabeled tick control.");
        }
        await increment.focus();
        await increment.press("Enter");
        if ((await count.textContent()).trim() !== "1" || await readTotal() !== denomination) {
          throw new Error("Choice " + choice + " failed keyboard increment for denomination " + denomination + ".");
        }
        await decrement.focus();
        await decrement.press("Space");
        if ((await count.textContent()).trim() !== "0" || await readTotal() !== 0) {
          throw new Error("Choice " + choice + " failed keyboard decrement for denomination " + denomination + ".");
        }
        await decrement.click();
        if ((await count.textContent()).trim() !== "0" || await readTotal() !== 0) {
          throw new Error("Choice " + choice + " allowed a negative denomination count for " + denomination + ".");
        }
      }
      await page.locator("#digital").fill("125.50");
      if (Math.abs(await readTotal() - 125.5) > 0.001) throw new Error("Choice " + choice + " digital amount did not update the preview total.");
      await scan("choice-" + choice + "-add");
      await page.locator(".theme-menu > summary").first().click();
      await page.locator(".theme-options button[data-theme=dark]").click();
      if (await page.locator("body").getAttribute("data-theme") !== "dark") throw new Error("Choice " + choice + " failed to apply Dark theme.");
      await page.locator(".theme-menu > summary").first().click();
      await page.locator(".theme-options button[data-theme=system]").click();
    }

    report.passed = report.blockingViolations.length === 0;
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
    if (!report.passed) {
      process.stderr.write("Accessibility gate found " + report.blockingViolations.length + " critical/serious WCAG violations.\n");
      for (const violation of report.blockingViolations) {
        process.stderr.write(JSON.stringify({ state: violation.state, id: violation.id, impact: violation.impact, help: violation.help, nodes: violation.nodes.map(node => ({ target: node.target, summary: node.summary })) }) + "\n");
      }
      process.stderr.write("Full report: artifacts/ui-quality/accessibility.json\n");
      process.exitCode = 1;
    } else {
      process.stdout.write("Accessibility gate passed with " + report.advisoryViolations.length + " moderate/minor advisory findings.\n");
    }
  } finally {
    await context.close();
    await browser.close();
    await server.close();
  }
}

main().catch(error => {
  process.stderr.write((error.stack || error.message) + "\n");
  process.exitCode = 1;
});
