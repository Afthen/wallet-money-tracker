"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../..");
const fixtureRoot = path.join(root, "tests", "fixtures", "round-3");
const output = path.join(root, "artifacts", "ui-quality", "round-3-previews");
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};
const choices = [
  { number: 1, name: "Precision Rows", selector: ".denom-list" },
  { number: 2, name: "Tally Board", selector: ".tally-grid" },
  { number: 3, name: "Compact Ledger", selector: ".compact-table" },
  { number: 4, name: "Native Control Center", selector: ".control-center" }
];

async function startFixtureServer() {
  const fixtureRealRoot = fs.realpathSync(fixtureRoot);
  const server = http.createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end("Method not allowed");
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url || "/", "http://localhost").pathname);
    } catch {
      response.writeHead(400).end("Invalid request path");
      return;
    }

    const target = path.resolve(fixtureRealRoot, "." + pathname);
    if (target === fixtureRealRoot || !target.startsWith(fixtureRealRoot + path.sep)) {
      response.writeHead(403).end("Forbidden");
      return;
    }

    fs.realpath(target, (realpathError, actualPath) => {
      if (realpathError || actualPath !== target ||
          (actualPath !== fixtureRealRoot && !actualPath.startsWith(fixtureRealRoot + path.sep))) {
        response.writeHead(404).end("Not found");
        return;
      }

      fs.stat(actualPath, (statError, stats) => {
        if (statError || !stats.isFile()) {
          response.writeHead(404).end("Not found");
          return;
        }

        response.writeHead(200, {
          "Cache-Control": "no-store",
          "Content-Length": stats.size,
          "Content-Type": mimeTypes[path.extname(actualPath).toLowerCase()] || "application/octet-stream",
          "X-Content-Type-Options": "nosniff"
        });
        if (request.method === "HEAD") {
          response.end();
          return;
        }
        fs.createReadStream(actualPath).pipe(response);
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    await new Promise(resolve => server.close(resolve));
    throw new Error("The private fixture server did not bind to a TCP port.");
  }

  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    })
  };
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const server = await startFixtureServer();
  let browser;
  let page;
  const errors = [];
  const reports = [];

  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
      colorScheme: "dark",
      reducedMotion: "reduce"
    });
    page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));

    for (const choice of choices) {
      const url = new URL(`choice-${choice.number}.html`, server.url).toString();
      const response = await page.goto(url, { waitUntil: "networkidle" });
      assert.equal(response && response.status(), 200, "Choice " + choice.number + " fixture must load");
      await page.locator("#home.active").waitFor();
      assert.equal(await page.locator(choice.selector).count(), 1,
        "Choice " + choice.number + " must expose its distinct Add component");

      const component = await page.locator(choice.selector).evaluate(element => {
        const style = getComputedStyle(element);
        return {
          tagName: element.tagName,
          className: String(element.className),
          children: element.childElementCount,
          tiles: element.querySelectorAll(".tally-tile").length,
          rows: element.querySelectorAll("[data-denom]").length,
          quick: element.querySelectorAll("[data-quick]").length,
          display: style.display,
          columns: style.gridTemplateColumns
        };
      });
      const signature = [
        component.tagName, component.className, component.children, component.tiles,
        component.rows, component.quick, component.display, component.columns
      ].join("|");
      assert.notEqual(signature, "||||||||", "Choice " + choice.number + " must expose a measurable component signature");

      const capture = async view => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        assert.equal(overflow, false, "Choice " + choice.number + " " + view + " must not overflow 390px");
        await page.screenshot({
          path: path.join(output, `choice-${choice.number}-${view}.png`),
          fullPage: false,
          animations: "disabled"
        });
      };

      await capture("home");
      await page.locator('[data-screen="add"]').click();
      await capture("add");

      let expected = 0;
      for (const denomination of [1000, 500, 200, 100, 50, 20, 10, 5, 1]) {
        const row = page.locator(`[data-denom="${denomination}"]`);
        await row.locator('[data-step="1"]').click();
        expected += denomination;
        assert.equal(await row.locator("output").textContent(), "1");
      }
      await page.locator("#digitalAmount").fill("123.45");
      expected += 123.45;
      assert.equal(
        await page.locator("#liveTotal").textContent(),
        "₱" + expected.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      );
      await page.locator("#digitalAmount").evaluate(element => {
        element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      });
      await page.locator("#digitalAmount").waitFor({ state: "visible" });
      await capture("add-bottom");

      for (const denomination of [1000, 500, 200, 100, 50, 20, 10, 5, 1]) {
        await page.locator(`[data-denom="${denomination}"] [data-step="-1"]`).click();
      }
      await page.locator("#digitalAmount").fill("0.00");
      assert.equal(await page.locator("#liveTotal").textContent(), "₱0.00");

      await page.locator("#themeButton").click();
      assert.equal(await page.locator("body").getAttribute("data-theme"), "light");
      await page.locator('[data-screen="activity"]').click();
      await capture("activity");
      await page.locator('[data-screen="partitions"]').click();
      await capture("partitions");

      reports.push({
        choice: choice.number,
        name: choice.name,
        signature,
        componentClass: component.className,
        children: component.children,
        tallyTiles: component.tiles,
        denominationRows: component.rows,
        quickActions: component.quick
      });
    }

    fs.writeFileSync(path.join(output, "report.json"), JSON.stringify({
      viewport: "390x844",
      choices: reports,
      checks: [
        "four unique Add component signatures",
        "Home/Add/Activity/Partitions navigation",
        "nine denomination steppers in both directions",
        "exact digital decimal entry",
        "live total and reset to zero",
        "theme switching",
        "no horizontal overflow on every captured screen",
        "no browser runtime errors"
      ]
    }, null, 2));
    const uniqueSignatures = new Set(reports.map(report => report.signature));
    assert.equal(uniqueSignatures.size, 4,
      "The four Add component treatments must be structurally distinct: " +
      JSON.stringify(reports.map(report => ({ choice: report.choice, signature: report.signature }))));
    assert.deepEqual(errors, [], "No browser runtime errors");
    process.stdout.write("Round 3: four screenshot fixtures passed navigation, denomination, digital-cent, live-total, theme, overflow, and distinct-component checks.\n");
  } finally {
    if (page) await page.close();
    if (browser) await browser.close();
    await server.close();
  }
}

main().catch(error => {
  process.stderr.write((error.stack || error.message) + "\n");
  process.exitCode = 1;
});
