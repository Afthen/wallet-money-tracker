"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "../..");
const reportDirectory = path.join(root, "artifacts", "ui-quality");
fs.mkdirSync(reportDirectory, { recursive: true });
const report = { checks: [], errors: [] };

function run(name, command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  report.checks.push({ name, status: result.status === 0 ? "passed" : "failed" });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) report.errors.push(name + ": " + result.error.message);
  if (result.status !== 0) report.errors.push(name + " exited with status " + result.status);
}

run("html-validate", "npx", ["--no-install", "html-validate", "index.html", "design/index.html", "design/round-1/choice-1.html", "design/round-1/choice-2.html", "design/round-1/choice-3.html", "design/round-1/choice-4.html", "design/round-2/choice-1.html", "design/round-2/choice-2.html", "design/round-2/choice-3.html", "design/round-2/choice-4.html"]);
run("stylelint", "npx", ["--no-install", "stylelint", "css/app.css", "--config", ".stylelintrc.json"]);

const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const repository = JSON.parse(fs.readFileSync(path.join(root, "agent-repo.json"), "utf8"));
for (const icon of manifest.icons || []) {
  const asset = path.resolve(root, icon.src.replace(/^\.\//, ""));
  if (!asset.startsWith(root + path.sep) || !fs.existsSync(asset)) report.errors.push("Manifest icon is missing or unsafe: " + icon.src);
}
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
if (duplicates.length) report.errors.push("Duplicate HTML IDs: " + [...new Set(duplicates)].join(", "));
for (const match of html.matchAll(/\b(?:src|href)=["']\.\/([^"'?#]+)["']/g)) {
  const relative = match[1];
  const asset = path.resolve(root, relative);
  if (!asset.startsWith(root + path.sep) || !fs.existsSync(asset)) report.errors.push("Broken local HTML reference: ./" + relative);
}
const roundOneAssets = repository.pages.assets.filter(asset => asset.startsWith("design/round-1/"));
const previewAssets = repository.pages.assets.filter(asset => asset.startsWith("design/round-2/"));
if (roundOneAssets.length !== 4) report.errors.push("Round-one design preview allowlist must preserve exactly four original pages.");
if (previewAssets.length !== 4) report.errors.push("Round-two design preview allowlist must contain exactly four pages.");
const architectureSignatures = new Set();
const layoutSignatures = new Set();
const addLayouts = new Set();
const expectedAddLayouts = ["launchpad-grid", "capture-stream", "partition-context", "native-sheet"];
const expectedArchitectures = ["command-deck", "ledger-stream", "partition-board", "native-ios"];
for (const relative of previewAssets) {
  const preview = fs.readFileSync(path.join(root, relative), "utf8");
  const denominationRows = (preview.match(/data-denom="[0-9]+"/g) || []).length / 2;
  const incrementButtons = (preview.match(/data-step="1"/g) || []).length;
  const decrementButtons = (preview.match(/data-step="-1"/g) || []).length;
  if (denominationRows !== 9 || incrementButtons !== 9 || decrementButtons !== 9) {
    report.errors.push("Design preview must expose nine physical denominations, each with decrement/count/increment controls: " + relative);
  }
  if (!preview.includes('<body data-architecture=') || !preview.includes('data-theme="dark"') || !preview.includes('data-theme="dark" aria-pressed="true">Dark') || !preview.includes('data-theme="system"')) report.errors.push("Design preview must default to Dark while retaining System and Light theme options: " + relative);
  if (!preview.includes('<details class="theme-menu">')) report.errors.push("Design preview theme control must be collapsed by default: " + relative);
  if (!preview.includes("Digital amount") || !preview.includes("Sample data")) report.errors.push("Design preview is missing exact digital amount entry or its synthetic-data label: " + relative);
  if (/\bindexedDB\b|serviceWorker\.register|fetch\s*\(/i.test(preview)) report.errors.push("Design preview must remain isolated from wallet storage and network access: " + relative);
  const architecture = (preview.match(/data-architecture="([^"]+)"/) || [])[1];
  if (!architecture || !expectedArchitectures.includes(architecture)) report.errors.push("Design preview has no recognized information architecture: " + relative);
  else architectureSignatures.add(architecture);
  const nav = (preview.match(/<nav class="screen-nav"[\s\S]*?<\/nav>/) || [""])[0];
  const navButtons = (nav.match(/<button/g) || []).length;
  const hasFloatingAction = /class="float-add"/.test(preview);
  const hasBoardGrid = /class="board-grid"/.test(preview);
  const hasIosSpaces = /class="ios-spaces"/.test(preview);
  const homeShape = [navButtons, hasFloatingAction, hasBoardGrid, hasIosSpaces, /class="launchpad"/.test(preview), /class="stream-total"/.test(preview), /class="board-total"/.test(preview), /class="ios-balance"/.test(preview)].join(":");
  layoutSignatures.add(homeShape);
  const addLayout = (preview.match(/data-add-layout="([^"]+)"/) || [])[1];
  if (!addLayout || !expectedAddLayouts.includes(addLayout)) report.errors.push("Design preview must have a distinct Add-screen layout: " + relative);
  else addLayouts.add(addLayout);
}
if (architectureSignatures.size !== 4) report.errors.push("All four design previews must use four distinct information architectures.");
if (addLayouts.size !== 4) report.errors.push("All four design previews must use four distinct Add-screen layouts.");
if (layoutSignatures.size !== 4) report.errors.push("Round-two home structures have collapsed; expected four distinct structural signatures.");

const serviceWorker = fs.readFileSync(path.join(root, "service-worker.js"), "utf8");
const precacheMatch = serviceWorker.match(/const APP_FILES = \[([\s\S]*?)\];/);
if (!precacheMatch) {
  report.errors.push("Could not locate the service-worker APP_FILES list.");
} else {
  const precache = [...precacheMatch[1].matchAll(/["']([^"']+)["']/g)].map(match => match[1]);
  for (const asset of precache) {
    const relative = asset === "./" ? "index.html" : asset.replace(/^\.\//, "");
    const resolved = path.resolve(root, relative);
    if (!resolved.startsWith(root + path.sep) || !fs.existsSync(resolved)) report.errors.push("Broken service-worker precache reference: " + asset);
  }
  const lazyPageAssets = new Set(["./goals.js"]);
  const pageAssets = repository.pages.assets.map(asset => "./" + asset).filter(asset => asset !== "./service-worker.js" && !asset.startsWith("./design/"));
  for (const asset of pageAssets) {
    if (!precache.includes(asset) && !lazyPageAssets.has(asset)) report.errors.push("Pages asset is missing from the service-worker precache or lazy-load allowlist: " + asset);
  }
}
report.checks.push({ name: "manifest-and-local-assets", status: report.errors.length ? "failed" : "passed" });
fs.writeFileSync(path.join(reportDirectory, "markup.json"), JSON.stringify(report, null, 2) + "\n");
if (report.errors.length) {
  for (const error of report.errors) process.stderr.write("UI quality: " + error + "\n");
  process.exitCode = 1;
} else {
  process.stdout.write("UI quality markup, styles, manifest, and local assets passed.\n");
}
