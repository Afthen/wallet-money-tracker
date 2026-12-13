"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { startDevServer } = require("../dev-server");

const root = path.resolve(__dirname, "../..");
const output = path.join(root, "artifacts", "ui-quality", "prototypes");
const choices = [1, 2, 3, 4];
const viewports = [
  { name: "phone-390", width: 390, height: 844 },
  { name: "desktop-1440", width: 1440, height: 900 }
];
const screens = ["home", "activity", "partitions", "add"];

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const server = await startDevServer({ root, host: "localhost", port: 0 });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    locale: "en-PH",
    timezoneId: "Asia/Manila",
    colorScheme: "light",
    reducedMotion: "reduce"
  });
  const page = await context.newPage();
  const report = {
    commit: process.env.UI_QUALITY_SHA || process.env.GITHUB_SHA || null,
    method: "Playwright Chromium; identical viewport/state capture; cross-prototype DOM and geometry comparison",
    screenshots: [],
    structures: [],
    errors: []
  };

  const inspect = async () => page.evaluate(() => {
    const rect = element => {
      if (!element) return null;
      const r = element.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    };
    const nav = document.querySelector(".screen-nav");
    const home = document.querySelector("#home");
    const form = document.querySelector(".entry-form");
    const hero = home?.querySelector(".balance,.stream-total,.board-total,.ios-balance");
    const partition = home?.querySelector(".quick,.transaction,.board-grid,.ios-spaces");
    const action = home?.querySelector('[data-go="add"],[data-screen="add"],.float-add,.launchpad button:first-child');
    const navStyle = nav ? getComputedStyle(nav) : null;
    const homeStyle = home ? getComputedStyle(home) : null;
    const formStyle = form ? getComputedStyle(form) : null;
    const visible = element => !!element && element.getBoundingClientRect().width > 0 && getComputedStyle(element).display !== "none";
    return {
      architecture: document.body.dataset.architecture,
      addLayout: form?.dataset.addLayout || null,
      nav: {
        position: navStyle?.position,
        direction: navStyle?.flexDirection,
        display: navStyle?.display,
        rect: rect(nav),
        labels: [...(nav?.querySelectorAll("button") || [])].map(button => (button.getAttribute("aria-label") || button.textContent).trim())
      },
      home: {
        display: homeStyle?.display,
        heroClass: hero?.className || hero?.tagName || null,
        heroRect: rect(hero),
        partitionClass: partition?.className || partition?.tagName || null,
        partitionRect: rect(partition),
        actionRect: rect(action),
        actionText: action?.textContent?.trim().slice(0, 50) || action?.getAttribute("aria-label") || null,
        visibleTopLevelSections: [...(home?.children || [])].filter(visible).map(element => element.className || element.tagName)
      },
      add: {
        formDisplay: formStyle?.display,
        formColumns: formStyle?.gridTemplateColumns,
        formRect: rect(form),
        denominationColumns: form ? getComputedStyle(form.querySelector(".denoms"))?.gridTemplateColumns : null,
        denominationRows: form?.querySelectorAll(".denom:not(.digital-denom)").length || 0
      },
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth
    };
  });

  const navigate = async state => {
    if (state === "home") {
      const control = page.locator('[data-screen="home"]:visible,[data-screen="board"]:visible').first();
      if (await control.count()) await control.click();
      else await page.locator("#home").waitFor({ state: "visible" });
    } else if (state === "add") {
      await page.locator('[data-screen="home"]:visible,[data-screen="board"]:visible').first().click().catch(() => {});
      await page.locator('[data-screen="add"]:visible,[data-go="add"]:visible').first().click();
    } else {
      await page.locator('[data-screen="' + state + '"]:visible,[data-go="' + state + '"]:visible').first().click();
    }
    await page.locator("#" + state + ".active").waitFor({ state: "visible" });
  };

  try {
    for (const choice of choices) {
      const url = new URL("design/round-2/choice-" + choice + ".html", server.url).toString();
      for (const viewport of viewports) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.goto(url, { waitUntil: "networkidle" });
        await page.locator("#home.active").waitFor({ state: "visible" });
        for (const state of screens) {
          if (state !== "home") await navigate(state);
          const metrics = await inspect();
          if (metrics.documentWidth > metrics.viewportWidth) {
            report.errors.push("Horizontal overflow: choice " + choice + ", " + state + ", " + viewport.name);
          }
          if (state === "home" || state === "add") {
            report.structures.push({ choice, viewport: viewport.name, state, ...metrics });
          }
          const file = "choice-" + choice + "-" + state + "-" + viewport.name + ".png";
          await page.screenshot({ path: path.join(output, file), fullPage: true, animations: "disabled" });
          report.screenshots.push({ choice, state, viewport: viewport.name, file });
          if (state === "add") {
            const count = page.locator('[data-count="1000"]');
            const before = Number((await page.locator("#entry-total").textContent()).replace(/[^0-9.-]/g, ""));
            await page.locator('[data-step="1"][data-denom="1000"]').click();
            if ((await count.textContent()).trim() !== "1") {
              report.errors.push("Choice " + choice + " denomination stepper did not increment.");
            }
            await page.locator("#digital").fill("125.50");
            const total = Number((await page.locator("#entry-total").textContent()).replace(/[^0-9.-]/g, ""));
            if (Math.abs(total - (before + 1125.5)) > 0.001) {
              report.errors.push("Choice " + choice + " denomination + Digital amount total is incorrect: " + total);
            }
          }
        }
      }
    }

    const phoneHome = report.structures.filter(item => item.state === "home" && item.viewport === "phone-390");
    const phoneAdd = report.structures.filter(item => item.state === "add" && item.viewport === "phone-390");
    const homeSignatures = new Set(phoneHome.map(item => JSON.stringify({
      heroClass: item.home.heroClass,
      partitionClass: item.home.partitionClass,
      navPosition: item.nav.position,
      navDirection: item.nav.direction,
      navY: item.nav.rect?.y,
      actionY: item.home.actionRect?.y,
      actionX: item.home.actionRect?.x,
      topSections: item.home.visibleTopLevelSections
    })));
    const addSignatures = new Set(phoneAdd.map(item => JSON.stringify({
      layout: item.addLayout,
      display: item.add.formDisplay,
      columns: item.add.formColumns,
      denominationColumns: item.add.denominationColumns
    })));
    report.comparison = {
      phoneViewport: "390x844",
      homeStructuralSignatures: homeSignatures.size,
      addStructuralSignatures: addSignatures.size,
      requiredDistinctHomeSignatures: 4,
      requiredDistinctAddSignatures: 4
    };
    if (phoneHome.length !== 4 || homeSignatures.size !== 4) {
      report.errors.push("Four materially distinct home compositions were not demonstrated at phone width.");
    }
    if (phoneAdd.length !== 4 || addSignatures.size !== 4) {
      report.errors.push("Four materially distinct Add compositions were not demonstrated at phone width.");
    }
    fs.writeFileSync(path.join(output, "comparison.json"), JSON.stringify(report, null, 2) + "\n");
    if (report.errors.length) {
      for (const error of report.errors) process.stderr.write(error + "\n");
      process.exitCode = 1;
    } else {
      process.stdout.write("Prototype browser review captured " + report.screenshots.length + " screenshots; four distinct home and Add structures verified.\n");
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
