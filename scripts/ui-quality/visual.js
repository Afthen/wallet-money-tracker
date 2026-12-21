"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { PNG } = require("pngjs");
const { startDevServer } = require("../dev-server");

const root = path.resolve(__dirname, "../..");
const baselinePath = path.join(root, "tests", "ui-quality", "visual-baseline.json");
const reportPath = path.join(root, "artifacts", "ui-quality", "visual.json");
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
  if (!(await page.locator("#dashboardScreen").evaluate(element => element.classList.contains("active")))) {
    const activeScreen = await page.locator(".screen.active").getAttribute("id");
    const back = activeScreen ? page.locator("#" + activeScreen + " .back-to-overview") : page.locator(".back-to-overview:visible").first();
    if (!(await back.count())) throw new Error("The current screen has no contextual route back to Overview.");
    await back.click();
    await page.locator("#dashboardScreen.active").waitFor({ state: "visible" });
    await waitForDrawerSettled(page);
  }
};
const openHistoryScreen = async page => {
  await openHomeScreen(page);
  await page.locator("#openHistoryButton").click();
  await page.waitForFunction(() => document.body.dataset.activeScreen === "ledgerScreen");
  await waitForDrawerSettled(page);
};
const openAddDialog = async page => {
  await openHistoryScreen(page);
  await page.locator("#openAddFromHistoryButton").click();
};
const waitForDrawerSettled = async page => {
  await page.waitForFunction(() => {
    const drawer = document.querySelector("#ledgerScreen");
    if (!drawer) return true;
    const active = document.body.dataset.activeScreen === "ledgerScreen";
    const top = drawer.getBoundingClientRect().top;
    return active ? top <= 1 : top >= window.innerHeight - 1;
  });
};
const openPartitionsScreen = async page => {
  await openHomeScreen(page);
  await page.locator("#openAllPartitionsButton").click();
  await page.waitForFunction(() => document.body.dataset.activeScreen === "accountsScreen");
  await waitForDrawerSettled(page);
};

const viewports = [
  { name: "phone-360", width: 360, height: 800 },
  { name: "phone-390", width: 390, height: 844 }
];

async function main() {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  const server = await startDevServer({ root, host: "localhost", port: 0 });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    locale: "en-PH",
    timezoneId: "Asia/Manila",
    colorScheme: "light",
    reducedMotion: "reduce"
  });
  const page = await context.newPage();
  const actual = {};
  const environment = { browser: "Playwright Chromium 1.58.0", runner: "ubuntu-24.04", locale: "en-PH", timezone: "Asia/Manila", colorScheme: "light", reducedMotion: "reduce" };
  const screenshotDirectory = path.join(root, "artifacts", "ui-quality", "screenshots");
  fs.mkdirSync(screenshotDirectory, { recursive: true });
  const report = { commit: process.env.UI_QUALITY_SHA || process.env.GITHUB_SHA || null, screenshots: [], mismatches: [] };
  const capture = async (name, viewport) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}" });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await waitForDrawerSettled(page);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      window.scrollTo(0, 0);
      for (const element of document.querySelectorAll("*")) {
        if (element.scrollTop) element.scrollTop = 0;
        if (element.scrollLeft) element.scrollLeft = 0;
      }
    });
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    const bytes = await page.screenshot({ animations: "disabled", caret: "hide", scale: "css" });
    const pixels = PNG.sync.read(bytes);
    const hash = crypto.createHash("sha256").update(pixels.data).digest("hex");
    const key = name + "@" + viewport.name;
    const fileName = key.replace(/[^a-z0-9-]/gi, "-") + ".png";
    fs.writeFileSync(path.join(screenshotDirectory, fileName), bytes);
    actual[key] = { width: pixels.width, height: pixels.height, pixelSha256: hash };
    report.screenshots.push({ key, width: pixels.width, height: pixels.height, pixelSha256: hash });
  };
  try {
    await page.addInitScript(() => {
      const fixedNow = Date.parse("2026-01-02T09:00:00.000Z");
      const NativeDate = Date;
      class FixedDate extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [fixedNow])); }
        static now() { return fixedNow; }
      }
      window.Date = FixedDate;
    });
    await page.goto(server.url, { waitUntil: "networkidle" });
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached" });
    await page.locator("#accountGrid .empty-state-action").waitFor({ state: "visible" });
    await page.addStyleTag({ content: ".toast,.app-update-notice{display:none!important}" });

    for (const viewport of viewports) {
      await openHomeScreen(page);
      await capture("home-empty", viewport);
      await openAddDialog(page);
      await capture("add-empty", viewport);
      await openHistoryScreen(page);
      await capture("activity-empty", viewport);
      await openPartitionsScreen(page);
      await capture("partitions-empty", viewport);
    }

    await openPartitionsScreen(page);
    await page.locator("#managePartitionsButton").click();
    await page.locator("#newPartitionName").fill("Visual wallet");
    await page.locator("#newPartitionType").selectOption("mixed");
    await page.locator("#createPartitionButton").click();
    await page.waitForFunction(() => [...document.querySelectorAll(".partition-manager-row")]
      .some(row => row.textContent.includes("Visual wallet")));
    await page.locator("#closePartitionManager").click();
    await openAddDialog(page);
    await page.locator("#descriptionInput").fill("Visual regression synthetic transaction");
    await page.locator("#dateInput").fill("2026-01-02");
    const movement = page.locator("#movementRows .movement-card").first();
    await movement.locator(".account-input").selectOption("Visual wallet");
    if (!(await movement.locator(".partition-type-input").isHidden())) {
      throw new Error("Partition type must remain hidden in ordinary transaction entry.");
    }
    await movement.locator(".digital-input").fill("1250");
    await movement.locator('[data-denom="1000"]').fill("1");
    await page.locator('#transactionForm button[type="submit"]').click();
    await openHomeScreen(page);

    for (const viewport of viewports) {
      await openHomeScreen(page);
      await capture("home-populated", viewport);
      await openHistoryScreen(page);
      await capture("activity-populated", viewport);
      await openAddDialog(page);
      await capture("add-populated", viewport);
      await openPartitionsScreen(page);
      await capture("partitions-populated", viewport);
      await page.locator('#allAccounts [data-open-partition="Visual wallet"]').click();
      await page.locator("#partitionDetailScreen.active").waitFor();
      await capture("partition-detail", viewport);
      await openPartitionsScreen(page);
    }

    await openHistoryScreen(page);
    await page.locator("#ledgerTransactions .transaction-item").first().waitFor({ state: "visible" });
    await page.locator("#ledgerTransactions .transaction-breakdown summary").first().waitFor({ state: "visible" });
    await page.locator("#ledgerTransactions .transaction-breakdown summary").first().click();
    await page.locator("#ledgerTransactions [data-edit]").first().click();
    await page.locator("#editDialog[open]").waitFor();
    await capture("transaction-edit-dialog", viewports[1]);
    await page.locator("#cancelEdit").click();
    await openPartitionsScreen(page);
    await page.locator('#allAccounts [data-open-partition="Visual wallet"]').click();
    await page.locator("#partitionDetailScreen.active").waitFor({ state: "visible" });
    await openAddDialog(page);
    const reconciliationToggle = page.locator("#reconciliationMode");
    await reconciliationToggle.waitFor({ state: "visible" });
    await reconciliationToggle.check();
    await page.locator("#movementRows .account-input").first().selectOption("Visual wallet");
    if (!(await reconciliationToggle.isChecked())) {
      throw new Error("Partition reconciliation did not activate the shared transaction form.");
    }
    const reconciliationRow = page.locator("#movementRows .movement-card").first();
    await reconciliationRow.locator('[data-denom="1000"]').fill("1");
    await reconciliationRow.locator(".digital-input").fill("1250");
    const reconciliationPreview = await reconciliationRow.locator(".movement-amount").innerText();
    if (!reconciliationPreview.includes("Expected ₱2,250.00") ||
        !reconciliationPreview.includes("Counted ₱2,250.00") ||
        !reconciliationPreview.includes("Difference: ₱0.00")) {
      throw new Error("The visual reconciliation state did not show a balanced in-form comparison: " + reconciliationPreview);
    }
    await capture("transaction-form-reconciliation-mode", viewports[1]);
    await reconciliationToggle.uncheck();

    if (process.env.UPDATE_UI_BASELINES === "1") {
      fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
      fs.writeFileSync(baselinePath, JSON.stringify({
        schemaVersion: 1,
        environment,
        screenshots: actual
      }, null, 2) + "\n");
      fs.copyFileSync(baselinePath, path.join(root, "artifacts", "ui-quality", "visual-baseline.json"));
      report.baselineUpdated = true;
    } else {
      if (!fs.existsSync(baselinePath)) throw new Error("Visual baseline is missing; establish it from a reviewed current-main run.");
      const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
      if (JSON.stringify(baseline.environment) !== JSON.stringify(environment)) {
        report.mismatches.push({ key: "environment", reason: "visual baseline environment differs from the pinned CI environment", expected: baseline.environment, actual: environment });
      }
      for (const [key, value] of Object.entries(actual)) {
        const expected = baseline.screenshots[key];
        if (!expected) report.mismatches.push({ key, reason: "missing baseline" });
        else if (expected.width !== value.width || expected.height !== value.height || expected.pixelSha256 !== value.pixelSha256) {
          report.mismatches.push({ key, expected, actual: value });
        }
      }
      for (const key of Object.keys(baseline.screenshots)) {
        if (!actual[key] && !key.includes("@desktop-")) report.mismatches.push({ key, reason: "baseline screenshot no longer produced" });
      }
    }
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    if (report.mismatches.length) {
      process.stderr.write("Visual regression detected " + report.mismatches.length + " screenshot differences. Review artifacts/ui-quality/visual.json.\n");
      process.exitCode = 1;
    } else {
      process.stdout.write(report.baselineUpdated
        ? "Generated " + report.screenshots.length + " deterministic visual baseline fingerprints.\n"
        : "Visual regression passed for " + report.screenshots.length + " screenshots.\n");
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
