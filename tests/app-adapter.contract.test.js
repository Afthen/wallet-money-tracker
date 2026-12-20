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
    assert.match(content, /wallet-money-tracker-v62/);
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


test("reconciliation is an inline Add-screen draft outside transaction form validation", () => {
  const html = read("index.html");
  const addStart = html.indexOf('<section class="screen" id="addScreen"');
  const accountsStart = html.indexOf('<section class="screen" id="accountsScreen"', addStart);
  const addScreen = html.slice(addStart, accountsStart);
  const formStart = addScreen.indexOf('<form id="transactionForm"');
  const panel = addScreen.indexOf('id="reconciliationPanel"');

  assert.ok(addStart >= 0 && accountsStart > addStart);
  assert.ok(formStart >= 0 && panel >= 0 && panel < formStart);
  assert.doesNotMatch(addScreen.slice(formStart, addScreen.indexOf("</form>", formStart)), /id="reconcileAccount"|id="reconcileDigitalCount"|id="reconcileDenominations"/);
  assert.doesNotMatch(html, /id="reconcileDialog"|id="reconcileForm"/);
  assert.match(html, /id="reconcilePanelToggle"/);
  assert.match(html, /id="reconcileResult"/);
});

test("reconciliation corrections are draft movements and use ordinary transaction persistence", () => {
  const app = read("src/app.ts");
  const controller = read("src/reconciliation-controller.ts");
  const storage = read("src/storage.ts");

  assert.match(app, /reconciliationControllerFunctions\.open/);
  assert.match(app, /reconciliationControllerFunctions\.handleAction/);
  assert.match(app, /transactionController\.createTransaction/);
  assert.match(app, /addReconciliationCorrection/);
  assert.doesNotMatch(app, /storageFunctions\.applyReconciliation|reconcileDialog/);
  assert.match(controller, /buildCorrectionMovement/);
  assert.match(controller, /addCorrection\(movement/);
  assert.doesNotMatch(controller, /applyReconciliation|showModal|confirm reconciliation/i);
  assert.doesNotMatch(storage, /applyReconciliation|prepareReconciliationAdjustment|type:\s*"reconciliation"/);
});

test("the unified transaction release advances the PWA cache", () => {
  for (const content of [read("src/service-worker.ts"), read("service-worker.js")]) {
    assert.match(content, /wallet-money-tracker-v62/);
  }
});


test("the partition manager adapter delegates create, type, and visibility to its typed controller", () => {
  const html = read("index.html");
  const app = read("src/app.ts");
  const controller = read("src/partition-management-controller.ts");

  assert.ok(html.indexOf("./js/partition-management-controller.js") < html.indexOf("./js/app.js"));
  assert.match(app, /partitionManagementControllerFunctions\\.createManagedPartition/);
  assert.match(app, /partitionManagementControllerFunctions\\.updateManagedPartitionType/);
  assert.match(app, /partitionManagementControllerFunctions\\.toggleManagedPartitionVisibility/);
  assert.match(app, /addEventListener\\("click", createManagedPartition\\)/);
  assert.match(app, /if \\(select\\) updateManagedPartitionType\\(select\\)/);
  assert.match(app, /if \\(visibilityButton\\) toggleManagedPartitionVisibility\\(visibilityButton\\)/);
  assert.match(controller, /export async function createManagedPartition/);
  assert.match(controller, /export async function updateManagedPartitionType/);
  assert.match(controller, /export async function toggleManagedPartitionVisibility/);
});
