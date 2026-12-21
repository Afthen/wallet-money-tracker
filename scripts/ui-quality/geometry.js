"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { startDevServer } = require("../dev-server");

const root = path.resolve(__dirname, "../..");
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

const viewports = [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
];

async function main() {
  const server = await startDevServer({ root, host: "localhost", port: 0 });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ locale: "en-PH", timezoneId: "Asia/Manila", reducedMotion: "reduce" });
  const page = await context.newPage();
  const report = { commit: process.env.UI_QUALITY_SHA || process.env.GITHUB_SHA || null, viewports: [], errors: [] };
  try {
    await page.goto(server.url, { waitUntil: "networkidle" });
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached" });
    const movement = page.locator("#movementRows .movement-card").first();
    await openPartitionsScreen(page);
    await page.locator("#managePartitionsButton").click();
    await page.locator("#newPartitionName").fill("Long custom partition name for responsive layout validation");
    await page.locator("#newPartitionType").selectOption("digital");
    await page.locator("#createPartitionButton").click();
    await page.waitForFunction(() => [...document.querySelectorAll(".partition-manager-row")]
      .some(row => row.textContent.includes("Long custom partition name for responsive layout validation")));
    await page.locator("#closePartitionManager").click();
    await openAddDialog(page);
    await movement.locator(".account-input").selectOption("Long custom partition name for responsive layout validation");
    await page.locator("#descriptionInput").fill("Long synthetic transaction description used to exercise narrow responsive layouts");
    await page.locator("#dateInput").fill(new Date().toISOString().slice(0, 10));
    if (!(await movement.locator(".partition-type-input").isHidden())) {
      throw new Error("Partition type must remain hidden in ordinary transaction entry.");
    }
    await movement.locator(".digital-input").fill("123456789.99");
    await page.setViewportSize({ width: 360, height: 800 });
    await page.locator("#addMovementButton").click();
    const secondMovement = page.locator("#movementRows .movement-card").nth(1);
    await secondMovement.locator(".new-partition-button").click();
    await secondMovement.locator(".new-partition-input").fill("Long secondary partition name for all-visible layout validation");
    await secondMovement.locator(".confirm-new-partition").click();
    await secondMovement.locator('[data-denom="1000"]').fill("1");
    if (await page.locator("#movementRows .movement-card").count() !== 2 ||
        !(await movement.isVisible()) || !(await secondMovement.isVisible())) {
      throw new Error("Responsive geometry fixture must show both partition movement cards simultaneously.");
    }
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) {
      throw new Error("Two visible partition cards overflow a 360px phone viewport.");
    }
    await page.locator('#transactionForm button[type="submit"]').click();
    await openHomeScreen(page);
    await page.locator("#recentTransactions").getByText("Long synthetic transaction description used to exercise narrow responsive layouts").waitFor();

    const states = [
      ["dashboard", () => openHomeScreen(page)],
      ["activity", () => openHistoryScreen(page)],
      ["add", () => openAddDialog(page)],
      ["partitions", () => openPartitionsScreen(page)]
    ];
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      for (const [name, navigate] of states) {
        await navigate();
        await page.locator(".screen.active").waitFor();
        const metrics = await page.evaluate(() => {
          const targets = [...document.querySelectorAll('button:not([disabled]),input:not([type="hidden"]):not(#reconciliationMode),select,textarea,[role="button"],.reconciliation-mode-toggle')]
            .filter(element => {
              const style = getComputedStyle(element);
              const rect = element.getBoundingClientRect();
              return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0 &&
                !element.closest('[hidden],[aria-hidden="true"]');
            })
            .map(element => {
              const rect = element.getBoundingClientRect();
              return { label: (element.getAttribute("aria-label") || element.innerText || element.id || element.tagName).trim().slice(0, 60), width: Math.round(rect.width), height: Math.round(rect.height) };
            });
          return {
            viewportWidth: window.innerWidth,
            documentWidth: document.documentElement.scrollWidth,
            bodyWidth: document.body.scrollWidth,
            activeScreen: document.querySelector(".screen.active")?.id,
            touchTargets: targets
          };
        });
        const overflow = Math.max(metrics.documentWidth, metrics.bodyWidth) > metrics.viewportWidth;
        const undersizedTargets = metrics.touchTargets.filter(target => target.width < 44 || target.height < 44);
        const record = { viewport, state: name, ...metrics, overflow, undersizedTargets };
        report.viewports.push(record);
        if (overflow) report.errors.push("Horizontal overflow in " + name + " at " + viewport.width + "px: " + JSON.stringify(metrics));
        if (undersizedTargets.length) report.errors.push("Touch targets below 44px in " + name + " at " + viewport.width + "px: " + JSON.stringify(undersizedTargets));
      }
    }
    for (let choice = 1; choice <= 4; choice++) {
      await page.goto(new URL("design/round-2/choice-" + choice + ".html", server.url).toString(), { waitUntil: "networkidle" });
      for (const viewport of viewports.slice(0, 2)) {
        await page.setViewportSize(viewport);
        for (const name of ["home", "activity", "partitions", "add"]) {
          if (name === "add") {
            await page.locator('[data-screen="home"]:visible').first().click();
            await page.locator('[data-screen="add"]:visible, [data-go="add"]:visible').first().click();
          } else {
            const navigationControl = page.locator("[data-screen=" + name + "]:visible, [data-go=" + name + "]:visible").first();
            await navigationControl.click();
          }
          const metrics = await page.evaluate(() => ({
            viewportWidth: window.innerWidth,
            documentWidth: document.documentElement.scrollWidth,
            bodyWidth: document.body.scrollWidth,
            overflowElements: [...document.querySelectorAll("body *")].map(element => {
              const rect = element.getBoundingClientRect();
              return { tag: element.tagName, id: element.id, className: typeof element.className === "string" ? element.className : "", text: (element.innerText || "").slice(0, 45), left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width) };
            }).filter(element => element.right > window.innerWidth + 1 || element.left < -1).slice(0, 20),
            undersizedTargets: [...document.querySelectorAll("button,input,select,textarea")].filter(element => {
              const rect = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden" && !element.closest("[hidden]") && (rect.width < 44 || rect.height < 44);
            }).map(element => ({ label: (element.getAttribute("aria-label") || element.innerText || element.id || element.tagName).trim().slice(0, 50), width: Math.round(element.getBoundingClientRect().width), height: Math.round(element.getBoundingClientRect().height) }))
          }));
          if (Math.max(metrics.documentWidth, metrics.bodyWidth) > metrics.viewportWidth) report.errors.push("Horizontal overflow in choice " + choice + " " + name + " at " + viewport.width + "px: " + JSON.stringify(metrics));
          if (metrics.undersizedTargets.length) report.errors.push("Touch target below 44px in choice " + choice + " " + name + " at " + viewport.width + "px: " + JSON.stringify(metrics.undersizedTargets));
          report.viewports.push({ choice, viewport, state: name, ...metrics });
        }
      }
    }
    fs.mkdirSync(path.join(root, "artifacts", "ui-quality"), { recursive: true });
    fs.writeFileSync(path.join(root, "artifacts", "ui-quality", "geometry.json"), JSON.stringify(report, null, 2) + "\n");
    if (report.errors.length) {
      for (const error of report.errors) process.stderr.write(error + "\n");
      process.exitCode = 1;
    } else {
      process.stdout.write("Responsive geometry passed across " + viewports.length + " viewports and " + states.length + " primary screens.\n");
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
