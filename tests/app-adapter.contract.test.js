"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("the app loads history and ledger query controllers before its adapter", () => {
  const html = read("index.html");
  const history = html.indexOf('./js/history-navigation-controller.js');
  const ledger = html.indexOf('./js/ledger-query-controller.js');
  const app = html.indexOf('./js/app.js');

  assert.ok(history >= 0 && ledger >= 0 && app >= 0);
  assert.ok(history < app);
  assert.ok(ledger < app);
  assert.ok(history < ledger);
});

test("the app adapter delegates history range calculation and ledger queries to typed controllers", () => {
  const source = read("src/app.ts");

  assert.match(source, /historyNavigationControllerFunctions\.rangeForPeriod/);
  assert.match(source, /historyNavigationControllerFunctions\.rangeForMonth/);
  assert.match(source, /historyNavigationControllerFunctions\.shiftMonth/);
  assert.match(source, /historyNavigationControllerFunctions\.navigationFromCustomRange/);
  assert.match(source, /ledgerQueryControllerFunctions\.queryLedger/);
  assert.match(source, /ledgerQueryControllerFunctions\.isCurrentRevision/);
  assert.doesNotMatch(source, /const dateBounded = Boolean\(startLabel \|\| endLabel\)/);
});

test("the service worker precaches the new controller scripts under a fresh cache", () => {
  const source = read("src/service-worker.ts");
  const generated = read("service-worker.js");

  for (const content of [source, generated]) {
    assert.match(content, /wallet-money-tracker-v61/);
    assert.match(content, /\.\/js\/history-navigation-controller\.js/);
    assert.match(content, /\.\/js\/ledger-query-controller\.js/);
  }
});

test("strict app adapter build is part of the normal typecheck and generated build", () => {
  const pkg = JSON.parse(read("package.json"));
  const config = JSON.parse(read("tsconfig.app.json"));

  assert.match(pkg.scripts.typecheck, /tsconfig\.app\.json/);
  assert.match(pkg.scripts["build:types"], /tsconfig\.app\.json/);
  assert.equal(config.compilerOptions.strict, true);
  assert.equal(config.compilerOptions.noEmitOnError, true);
  assert.equal(config.compilerOptions.outFile, "js/app.js");
});
