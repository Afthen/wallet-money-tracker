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
  fs.mkdirSync(outputDirectory, { recursive: true });
  const build = spawnSync(process.execPath, [path.join(root, "scripts", "build-pages-site.js"), siteDirectory], { cwd: root, encoding: "utf8" });
  if (build.status !== 0) throw new Error(build.stderr || "Pages artifact build failed.");
  const server = await serveStatic(siteDirectory);
  try {
    const chromePath = require("playwright").chromium.executablePath();
    const lighthousePackage = path.dirname(require.resolve("lighthouse"));
    const cli = path.resolve(lighthousePackage, "../cli/index.js");
    if (!fs.existsSync(cli)) throw new Error("Pinned Lighthouse CLI entry was not found: " + cli);
    const runs = [];
    for (let index = 1; index <= 3; index++) {
      const reportPath = path.join(outputDirectory, "run-" + index + ".json");
      const result = spawnSync(process.execPath, [
        cli, server.url,
        "--quiet",
        "--output=json",
        "--output-path=" + reportPath,
        "--chrome-path=" + chromePath,
        "--chrome-flags=--headless --no-sandbox --disable-dev-shm-usage",
        "--only-categories=performance,accessibility,best-practices"
      ], { cwd: root, encoding: "utf8", stdio: "inherit", timeout: 120000 });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error("Lighthouse run " + index + " failed with status " + result.status);
      const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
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
    }
    const keys = Object.keys(runs[0]);
    const summary = {};
    for (const key of keys) summary[key] = median(runs.map(run => run[key]));
    const budgets = JSON.parse(fs.readFileSync(budgetPath, "utf8"));
    const violations = [];
    if (budgets.thresholds) {
      for (const [metric, rule] of Object.entries(budgets.thresholds)) {
        if (summary[metric] < rule.min || summary[metric] > rule.max) {
          violations.push({ metric, actual: summary[metric], ...rule });
        }
      }
    }
    const result = { schemaVersion: 1, commit: process.env.GITHUB_SHA || null, runCount: runs.length, runs, median: summary, budgets, violations };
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
