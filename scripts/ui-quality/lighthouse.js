"use strict";

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "../..");
const outputDirectory = path.join(root, "artifacts", "ui-quality", "lighthouse");
const siteDirectory = path.join(os.tmpdir(), "wallet-money-tracker-ui-quality-site-" + process.pid);
const budgetPath = path.join(root, "tests", "ui-quality", "lighthouse-budgets.json");
const mimeTypes = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function serveStatic(directory) {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const target = path.resolve(directory, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!target.startsWith(directory + path.sep)) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    fs.readFile(target, (error, content) => {
      if (error) { response.writeHead(404).end("Not found"); return; }
      response.writeHead(200, {
        "Content-Type": mimeTypes[path.extname(target).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      }).end(content);
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "localhost", resolve);
  });
  const address = server.address();
  return { url: "http://localhost:" + address.port + "/", close: () => new Promise(resolve => server.close(resolve)) };
}

async function main() {
  const lighthouseModule = await import("lighthouse");
  const lighthouse = lighthouseModule.default;
  const chromeLauncher = require("chrome-launcher");
  fs.mkdirSync(outputDirectory, { recursive: true });
  const build = spawnSync(process.execPath, [path.join(root, "scripts", "build-pages-site.js"), siteDirectory], { cwd: root, encoding: "utf8" });
  if (build.status !== 0) throw new Error(build.stderr || "Pages artifact build failed.");
  const server = await serveStatic(siteDirectory);
  try {
    const chromePath = require("playwright").chromium.executablePath();
    const runs = [];
    for (let index = 1; index <= 3; index++) {
      const chrome = await chromeLauncher.launch({
        chromePath,
        chromeFlags: [
          "--headless",
          "--no-sandbox",
          "--disable-dev-shm-usage",
          "--disable-background-networking",
          "--disable-extensions",
          "--disable-sync",
          "--no-first-run",
          "--no-default-browser-check"
        ],
        logLevel: "error"
      });
      try {
        const result = await lighthouse(server.url, {
          port: chrome.port,
          output: "json",
          logLevel: "error",
          onlyCategories: ["performance", "accessibility", "best-practices"],
          formFactor: "mobile",
          throttlingMethod: "simulate",
          screenEmulation: { mobile: true, width: 390, height: 844, deviceScaleFactor: 1, disabled: false },
          maxWaitForFcp: 15000,
          maxWaitForLoad: 30000
        });
        if (!result || !result.lhr) throw new Error("Lighthouse returned no result for run " + index);
        const report = result.lhr;
        fs.writeFileSync(path.join(outputDirectory, "run-" + index + ".json"), JSON.stringify(report, null, 2) + "\n");
        const audits = report.audits;
        runs.push({
          performance: report.categories.performance.score,
          accessibility: report.categories.accessibility.score,
          bestPractices: report.categories["best-practices"].score,
          lcpMs: audits["largest-contentful-paint"].numericValue,
          cls: audits["cumulative-layout-shift"].numericValue,
          tbtMs: audits["total-blocking-time"].numericValue,
          fcpMs: audits["first-contentful-paint"].numericValue,
          transferBytes: audits["total-byte-weight"].numericValue
        });
      } finally {
        await chrome.kill();
      }
    }
    const keys = Object.keys(runs[0]);
    const summary = {};
    for (const key of keys) summary[key] = median(runs.map(run => run[key]));
    const budgets = JSON.parse(fs.readFileSync(budgetPath, "utf8"));
    const violations = [];
    if (budgets.thresholds) {
      for (const [metric, rule] of Object.entries(budgets.thresholds)) {
        const outsideBudget = value =>
          (rule.min !== undefined && value < rule.min) ||
          (rule.max !== undefined && value > rule.max);
        if (outsideBudget(summary[metric])) {
          violations.push({ metric, scope: "median", actual: summary[metric], ...rule });
        }
        runs.forEach((run, index) => {
          if (outsideBudget(run[metric])) {
            violations.push({ metric, scope: "run-" + (index + 1), actual: run[metric], ...rule });
          }
        });
      }
    }
    const result = { schemaVersion: 1, commit: process.env.UI_QUALITY_SHA || process.env.GITHUB_SHA || null, environment: { formFactor: "mobile", throttlingMethod: "simulate", screenEmulation: { width: 390, height: 844, deviceScaleFactor: 1 } }, runCount: runs.length, runs, median: summary, budgets, violations };
    fs.writeFileSync(path.join(outputDirectory, "summary.json"), JSON.stringify(result, null, 2) + "\n");
    if (violations.length) {
      for (const violation of violations) process.stderr.write("Lighthouse budget exceeded: " + JSON.stringify(violation) + "\n");
      process.exitCode = 1;
    } else {
      process.stdout.write("Lighthouse completed three mobile lab runs. Median metrics: " + JSON.stringify(summary) + "\n");
      if (!budgets.thresholds) process.stdout.write("No blocking budgets are set yet; this run establishes the baseline only.\n");
    }
  } finally {
    await server.close();
    fs.rmSync(siteDirectory, { recursive: true, force: true });
  }
}

main().catch(error => {
  process.stderr.write((error.stack || error.message) + "\n");
  process.exitCode = 1;
});
