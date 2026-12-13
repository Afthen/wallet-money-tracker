"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { startDevServer } = require("../dev-server");

const root = path.resolve(__dirname, "../..");
const output = path.join(root, "artifacts", "ui-quality", "round-2-previews");
const choices = [
  { number: 4, name: "Native iOS" },
  { number: 1, name: "Command Deck" },
  { number: 2, name: "Ledger Stream" },
  { number: 3, name: "Partition Board" }
];
const themes = ["dark", "light"];

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const server = await startDevServer({ root, host: "localhost", port: 0 });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
    reducedMotion: "reduce"
  });
  const captured = [];

  try {
    for (const choice of choices) {
      const url = new URL("design/round-2/choice-" + choice.number + ".html", server.url).toString();
      await page.goto(url, { waitUntil: "networkidle" });
      await page.locator("#home.active").waitFor({ state: "visible" });
      for (const theme of themes) {
        await page.evaluate(value => {
          document.body.dataset.theme = value;
          document.querySelectorAll(".theme-options button[data-theme]").forEach(button => {
            button.setAttribute("aria-pressed", String(button.dataset.theme === value));
          });
        }, theme);
        const filename = "choice-" + choice.number + "-" + theme + ".png";
        await page.screenshot({
          path: path.join(output, filename),
          fullPage: true,
          animations: "disabled"
        });
        captured.push({ ...choice, theme, filename });
      }
    }

    const cards = choices.map(choice => {
      const dark = captured.find(item => item.number === choice.number && item.theme === "dark");
      const light = captured.find(item => item.number === choice.number && item.theme === "light");
      return '<article><h2>' + choice.number + ' · ' + choice.name + '</h2>' +
        '<div class="pair"><a href="' + dark.filename + '"><img src="' + dark.filename +
        '" alt="' + choice.name + ' in dark mode"><strong>Dark · preferred</strong></a>' +
        '<a href="' + light.filename + '"><img src="' + light.filename +
        '" alt="' + choice.name + ' in light mode"><strong>Light</strong></a></div></article>';
    }).join("\n");
    const html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Round 2 · Dark and light previews</title><style>' +
      'body{margin:0;padding:24px;background:#17181d;color:#f4f4f7;font:15px system-ui,sans-serif}' +
      'main{max-width:1100px;margin:auto}h1{font-size:32px;letter-spacing:-.04em;margin-bottom:8px}' +
      'p{color:#b7b8c2;line-height:1.5}article{margin:28px 0}h2{font-size:18px;margin:0 0 12px}' +
      '.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px}' +
      'a{display:flex;flex-direction:column;gap:8px;color:inherit;text-decoration:none}' +
      'img{display:block;width:100%;height:auto;border:1px solid #41424b;border-radius:12px;background:#24252b}' +
      'strong{font-size:13px;color:#c8c9d1}@media(max-width:650px){body{padding:16px}.pair{grid-template-columns:1fr 1fr;gap:8px}h1{font-size:26px}}' +
      '</style></head><body><main><h1>Round 2 · Visual comparison</h1>' +
      '<p>Four concepts, ranked in the requested order. Each pair uses the same 390 × 844 mobile viewport. Dark mode is shown first; light mode is included for comparison.</p>' +
      cards + '</main></body></html>';
    fs.writeFileSync(path.join(output, "index.html"), html);
    fs.writeFileSync(path.join(output, "README.txt"),
      "Round 2 screenshot previews\n\n" +
      "Open index.html to compare all four concepts in dark and light mode.\n" +
      "Order follows the owner's preference: 4, 1, 2, 3.\n" +
      "All screenshots use Playwright Chromium at 390 x 844 with synthetic sample data.\n" +
      "The prototype theme control is collapsed to a small icon; dark mode is the default.\n");
    process.stdout.write("Captured eight comparable Round 2 screenshots (four concepts × two themes).\n");
  } finally {
    await page.close();
    await browser.close();
    await server.close();
  }
}

main().catch(error => {
  process.stderr.write((error.stack || error.message) + "\n");
  process.exitCode = 1;
});
