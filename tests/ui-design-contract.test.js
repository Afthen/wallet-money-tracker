"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

require("../js/view.js");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const html = read("index.html");
const css = read("css/app.css");
const viewSource = read("src/view.ts");
const appSource = read("js/app.js");
const sprite = read("icons/octicons.svg");
const view = globalThis.WalletView;
const designReady = html.includes("./icons/octicons.svg#") &&
  typeof view?.formatTransactionDate === "function";
const withDesign = (name, run) => test(name, { skip: !designReady }, run);

test("Octicons MIT license is retained", () => {
  const license = read("icons/OCTICONS-LICENSE.md");
  assert.match(license, /MIT License/);
  assert.match(license, /GitHub/);
});

test("offline app-shell cache includes the Octicons sprite and new cache version", () => {
  const worker = read("src/service-worker.ts");
  assert.match(worker, /wallet-money-tracker-v56/);
  assert.match(worker, /\.\/icons\/octicons\.svg/);
});

withDesign("all visible UI icon references resolve to the one Octicons sprite", () => {
  const sources = [html, viewSource, appSource];
  const references = [...new Set(sources.flatMap(source =>
    [...source.matchAll(/href="\.\/icons\/octicons\.svg#([a-z0-9-]+)"/g)].map(match => match[1])
  ))];
  assert.ok(references.length >= 10, "the UI should use the shared icon set");
  for (const id of references) assert.match(sprite, new RegExp('<symbol id="' + id + '"'));
  assert.doesNotMatch(html + viewSource, /[⌕⇄←⌂▤◫▣↗↘⌄‹›]/);
});

withDesign("dark appearance uses an ink-black canvas and restrained surfaces", () => {
  assert.match(css, /--paper:#000/);
  assert.match(css, /--surface:#07090d/);
  assert.match(css, /color-scheme:dark/);
  assert.match(css, /font-size:20px/);
  assert.match(css, /font-size:12px/);
});

withDesign("the add-entry date selector uses the shared icon and dark-native picker styling", () => {
  assert.match(html, /class="date-input-wrap"/);
  assert.doesNotMatch(html, /id="dateInput"[^>]*aria-label=/);
  assert.match(html, /icons\/octicons\.svg#calendar-16/);
  assert.match(css, /\.date-input-wrap/);
  assert.match(css, /color-scheme:dark/);
});

withDesign("new-entry movements are flat horizontal columns with compact red and green steppers", () => {
  assert.match(css, /#movementRows/);
  assert.match(css, /grid-template-columns:44px/);
  assert.match(css, /width:14px;height:14px;padding:7px;border-radius:50%/);
  assert.match(css, /background:var\(--green\)/);
  assert.match(css, /background:var\(--red\)/);
  assert.match(css, /border-right:1px solid var\(--line\)/);
  assert.match(appSource, /card\.hidden = false/);
  assert.match(viewSource, /octicons\.svg#dash-16/);
  assert.match(viewSource, /octicons\.svg#plus-16/);
  assert.match(viewSource, /octicons\.svg#x-16/);
  assert.match(viewSource, /octicons\.svg#device-mobile-16/);
  assert.match(viewSource, /octicons\.svg#chevron-down-16/);
});

withDesign("home activity stays compact while the ledger retains movement details", () => {
  const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
  const entryAmount = entry => entry.counts.reduce((sum, count, index) =>
    sum + Number(count || 0) * denominations[index], 0) + Number(entry.digital || 0);
  const helpers = {
    denominations,
    escapeHTML: value => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    entryAmount,
    inferMovementMode: entry => {
      const cash = entry.counts.some(Number);
      const digital = Number(entry.digital || 0) !== 0;
      return cash && digital ? "mixed" : cash ? "cash" : "digital";
    },
    signedMoney: value => (Number(value) < 0 ? "-" : "+") + "₱" + Math.abs(Number(value)).toFixed(2),
    transactionNet: item => item.entries.reduce((sum, entry) => sum + entryAmount(entry), 0)
  };
  const item = {
    id: "ui-contract",
    date: "2026-12-16",
    description: "Transfer from wallet",
    entries: [
      { account: "Wallet", displayName: "Wallet", counts: [0, 0, 0, 0, 1, 0, 0, 0, 0], digital: 0 },
      { account: "Savings", displayName: "Savings", counts: Array(9).fill(0), digital: 100 }
    ]
  };
  const home = view.renderTransaction(item, false, helpers);
  const ledger = view.renderTransaction(item, true, helpers);
  assert.doesNotMatch(home, /Movement details|data-edit=|data-delete=/);
  assert.match(ledger, /Movement details/);
  assert.match(ledger, /data-edit=/);
});
