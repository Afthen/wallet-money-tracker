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
    const currentViewport = page.viewportSize();
    if (!currentViewport || currentViewport.width !== viewport.width || currentViewport.height !== viewport.height) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
    }
    await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}" });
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
      await page.locator('.bottom-nav [data-screen="dashboardScreen"]').click();
      await capture("home-empty", viewport);
      await page.locator('.bottom-nav [data-screen="addScreen"]').click();
      await capture("add-empty", viewport);
      await page.locator('.bottom-nav [data-screen="ledgerScreen"]').click();
      await capture("activity-empty", viewport);
      await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
      await capture("partitions-empty", viewport);
    }

    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await page.locator("#descriptionInput").fill("Visual regression synthetic transaction");
    await page.locator("#dateInput").fill("2026-01-02");
    const movement = page.locator("#movementRows .movement-card").first();
    await movement.locator(".account-input").fill("Visual wallet");
    await movement.locator(".partition-type-input").selectOption("mixed");
    await movement.locator(".digital-input").fill("1250");
    await movement.locator('[data-denom="1000"]').fill("1");
    await page.locator("#addMovementButton").click();
    const secondMovement = page.locator("#movementRows .movement-card").nth(1);
    await secondMovement.locator(".account-input").fill("Visual savings");
    await secondMovement.locator(".partition-type-input").selectOption("digital");
    await secondMovement.locator(".digital-input").fill("25");
    await page.locator('#transactionForm button[type="submit"]').click();
    await page.locator('.bottom-nav [data-screen="dashboardScreen"]').click();
    const homeActivity = await page.locator("#recentTransactions .transaction-item").first().evaluate(row => ({
      description: row.querySelector(".transaction-description")?.textContent?.trim(),
      metadata: row.querySelector(".transaction-meta")?.textContent?.trim(),
      hasMovementDisclosure: Boolean(row.querySelector(".transaction-breakdown")),
      amount: row.querySelector(".transaction-amount")?.textContent?.trim()
    }));
    const lightBalanceSurface = await page.locator("#dashboardScreen .hero-card").evaluate(element => getComputedStyle(element).backgroundColor);
    if (homeActivity.hasMovementDisclosure || !homeActivity.metadata?.includes("Fri, Jan 2, 2026") ||
        !homeActivity.description?.includes("Visual regression") || !homeActivity.amount ||
        lightBalanceSurface !== "rgb(255, 255, 255)" || await page.locator(".topbar").count()) {
      throw new Error("Compact home activity, light balance surface, or header removal regressed: " + JSON.stringify({ homeActivity, lightBalanceSurface }));
    }

    for (const viewport of viewports) {
      await page.locator('.bottom-nav [data-screen="dashboardScreen"]').click();
      await capture("home-populated", viewport);
      await page.locator('.bottom-nav [data-screen="ledgerScreen"]').click();
      const ledgerDate = await page.locator("#ledgerTransactions .ledger-day-heading").first().textContent();
      if (!ledgerDate?.includes("Friday") || !ledgerDate.includes("January") || !ledgerDate.includes("2026")) {
        throw new Error("Ledger date must retain weekday, full month, and year: " + ledgerDate);
      }
      await capture("activity-populated", viewport);
      await page.locator('.bottom-nav [data-screen="addScreen"]').click();
      await page.locator("#addMovementButton").click();
      const secondFormMovement = page.locator("#movementRows .movement-card").nth(1);
      await secondFormMovement.locator(".account-input").fill("Visual reserve " + viewport.width);
      const fullNameLayout = await secondFormMovement.evaluate(card => {
        const label = card.querySelector(".account-field");
        return { labelWidth: label.getBoundingClientRect().width, cardWidth: card.getBoundingClientRect().width };
      });
      if (fullNameLayout.labelWidth < fullNameLayout.cardWidth - 34) {
        throw new Error("The complete partition name must have a full-width input row at " + viewport.width + "px: " + JSON.stringify(fullNameLayout));
      }
      await secondFormMovement.locator(".partition-type-input").selectOption("digital");
      await secondFormMovement.locator(".digital-input").fill("25");
      const columns = page.locator("#movementRows");
      await columns.evaluate(element => { element.scrollLeft = 0; });
      await columns.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollTo(0, 0));
      await capture("add-populated-first-column", viewport);
      const secondColumn = columns.locator(".movement-card").nth(1);
      await secondColumn.scrollIntoViewIfNeeded();
      await columns.evaluate(element => { element.scrollLeft = element.scrollWidth; });
      await secondColumn.scrollIntoViewIfNeeded();
      const secondColumnBounds = await secondColumn.boundingBox();
      const columnViewportBounds = await columns.boundingBox();
      if (!secondColumnBounds || !columnViewportBounds ||
          secondColumnBounds.x < columnViewportBounds.x - 1 ||
          secondColumnBounds.x + secondColumnBounds.width > columnViewportBounds.x + columnViewportBounds.width + 1) {
        throw new Error("The second partition column is not fully visible in the horizontal scroll viewport.");
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await capture("add-populated-second-column", viewport);
      await columns.evaluate(element => { element.scrollLeft = 0; });
      await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
      await capture("partitions-populated", viewport);
      await page.locator('#allAccounts [data-open-partition="Visual wallet"]').click();
      await page.locator("#partitionDetailScreen.active").waitFor();
      await capture("partition-detail", viewport);
      await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
    }

    await page.locator('.bottom-nav [data-screen="ledgerScreen"]').click();
    await page.locator("#ledgerTransactions .transaction-item").first().waitFor({ state: "visible" });
    await page.locator("#ledgerTransactions .transaction-breakdown summary").first().waitFor({ state: "visible" });
    await page.locator("#ledgerTransactions .transaction-breakdown summary").first().click();
    await page.locator("#ledgerTransactions [data-edit]").first().click();
    await page.locator("#editDialog[open]").waitFor();
    await capture("transaction-edit-dialog", viewports[1]);
    await page.locator("#cancelEdit").click();
    await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
    await page.locator('#allAccounts [data-open-partition="Visual wallet"]').click();
    await page.locator("#partitionReconcileButton").click();
    await page.locator("#reconcileDialog[open]").waitFor();
    await capture("cash-reconciliation-dialog", viewports[1]);
    await page.locator("#closeReconcile").click();
    await page.locator("#reconcileDialog[open]").waitFor({ state: "detached" });

    await page.locator('.bottom-nav [data-screen="dashboardScreen"]').click();
    await page.locator(".appearance-menu > summary").click();
    await page.locator("#themePreference").selectOption("dark");
    const darkBackground = await page.locator("body").evaluate(element => getComputedStyle(element).backgroundColor.match(/[0-9.]+/g).map(Number));
    if (Math.max(...darkBackground) - Math.min(...darkBackground) > 20) {
      throw new Error("Dark page background should be neutral and low-saturation: " + JSON.stringify(darkBackground));
    }
    const transferContrast = await page.locator("#guidedTransferButton").evaluate(button => {
      const foreground = getComputedStyle(button).color.match(/[0-9.]+/g).map(Number);
      const background = getComputedStyle(button.closest(".transfer-helper")).backgroundColor.match(/[0-9.]+/g).map(Number);
      const luminance = values => {
        const channels = values.slice(0, 3).map(value => {
          const normalized = value / 255;
          return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
        });
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      const a = luminance(foreground), b = luminance(background);
      return { ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), background };
    });
    if (transferContrast.ratio < 4.5 || Math.max(...transferContrast.background) > 80) {
      throw new Error("Guided-transfer CTA must have accessible contrast on a dark surface: " + JSON.stringify(transferContrast));
    }
    for (const viewport of viewports) {
      await page.locator('.bottom-nav [data-screen="dashboardScreen"]').click();
      await capture("home-populated-dark", viewport);
      await page.locator('.bottom-nav [data-screen="addScreen"]').click();
      await page.locator("#addMovementButton").click();
      const secondFormMovement = page.locator("#movementRows .movement-card").nth(1);
      await secondFormMovement.locator(".account-input").fill("Visual reserve dark " + viewport.width);
      await secondFormMovement.locator(".partition-type-input").selectOption("digital");
      await secondFormMovement.locator(".digital-input").fill("25");
      const columns = page.locator("#movementRows");
      await columns.evaluate(element => { element.scrollLeft = 0; });
      await columns.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollTo(0, 0));
      await capture("add-populated-dark-first-column", viewport);
      const secondColumn = columns.locator(".movement-card").nth(1);
      await secondColumn.scrollIntoViewIfNeeded();
      await columns.evaluate(element => { element.scrollLeft = element.scrollWidth; });
      await secondColumn.scrollIntoViewIfNeeded();
      const secondColumnBounds = await secondColumn.boundingBox();
      const columnViewportBounds = await columns.boundingBox();
      if (!secondColumnBounds || !columnViewportBounds ||
          secondColumnBounds.x < columnViewportBounds.x - 1 ||
          secondColumnBounds.x + secondColumnBounds.width > columnViewportBounds.x + columnViewportBounds.width + 1) {
        throw new Error("The second dark-theme partition column is not fully visible in the horizontal scroll viewport.");
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await capture("add-populated-dark-second-column", viewport);
      await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
      await page.locator('#allAccounts [data-open-partition="Visual wallet"]').click();
      await page.locator("#partitionDetailScreen.active").waitFor();
      const denominationChip = await page.locator("#partitionDenominations span").first().evaluate(element => {
        const rect = element.getBoundingClientRect();
        const parent = element.parentElement.getBoundingClientRect();
        return { width: rect.width, height: rect.height, left: rect.left, right: rect.right, parentLeft: parent.left, parentRight: parent.right, text: element.textContent.trim() };
      });
      if (denominationChip.width < 45 || denominationChip.height < 28 ||
          denominationChip.left < denominationChip.parentLeft || denominationChip.right > denominationChip.parentRight + 1) {
        throw new Error("Partition denomination chip has an invalid or clipped bounding box: " + JSON.stringify(denominationChip));
      }
      await capture("partition-detail-dark", viewport);
    }
    await page.locator('.bottom-nav [data-screen="dashboardScreen"]').click();
    if (!(await page.locator(".appearance-menu").evaluate(element => element.open))) {
      await page.locator(".appearance-menu > summary").click();
    }
    await page.locator("#themePreference").selectOption("system");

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
