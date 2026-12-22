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
    assert.match(content, /wallet-money-tracker-v78/);
    assert.match(content, /\.\/js\/history-navigation-controller\.js/);
    assert.match(content, /\.\/js\/ledger-query-controller\.js/);
    assert.doesNotMatch(content, /\.\/goals\.js/);
  }
});

test("standalone Goals runtime is removed from the offline app shell", () => {
  for (const content of [read("src/service-worker.ts"), read("service-worker.js")]) {
    assert.doesNotMatch(content, /APP_FILES[\s\S]*?\.\/goals\.js/);
    assert.match(content, /wallet-money-tracker-v78/);
  }
});

test("savings goals are configured per partition in ordinary transaction creation", () => {
  const view = read("src/view.ts");
  const app = read("src/app.ts");
  const storage = read("src/storage.ts");
  const html = read("index.html");
  assert.match(view, /class="goal-enabled"/);
  assert.match(app, /readPartitionGoalUpdates/);
  assert.match(app, /toggleLabel\.hidden = !isNewPartition/);
  assert.match(app, /selected\?\.dataset\.newPartition !== "true"/);
  assert.match(app, /goalUpdates/);
  assert.match(storage, /goalUpdates: readonly/);
  assert.match(storage, /partitions\.get\(update\.account\)/);
  assert.match(storage, /transactions\.put\(withIndexes\(item\)\)/);
  assert.doesNotMatch(html, /openGoalsButton|goalsScreen|goalContributionDialog/);
  assert.match(html, /id="goalReminder"/);
  assert.match(html, /id="partitionGoalDetail"/);
});
// Keep reminder eligibility deterministic and independent of browser timing.
test("goal reminders and pause controls remain partition-contextual", () => {
  const app = read("src/app.ts");
  assert.match(app, /goalOccurrenceDates\(goal\.createdDate/);
  assert.match(app, /goal\.paused/);
  assert.match(app, /partition\.isRetired/);
  assert.match(app, /savedCents >= goal\.targetCents/);
  assert.match(app, /calculateGoalRecovery\(goal\.targetCents/);
  assert.match(app, /getTransactionsByDateRange/);
  assert.match(app, /clock >= \(item\.goal\.reminderTime/);
  assert.match(app, /data-toggle-goal-pause/);
  assert.match(app, /setPartitionGoal\(account/);
  assert.match(app, /data-goal-reminder-open/);
});
test("new goal settings validate before partition registration", () => {
  const app = read("src/app.ts");
  const readerStart = app.indexOf("function readPartitionGoalUpdates");
  const readerEnd = app.indexOf("function addMovementRow", readerStart);
  const reader = app.slice(readerStart, readerEnd);
  assert.match(reader, /if \(!account \|\| !toggle\)/);
  assert.doesNotMatch(reader, /if \(!account \|\| !partition \|\| !toggle\)/);
  assert.ok(app.indexOf("const goalUpdates = isReconciliation") < app.indexOf("await ensurePartitionRegistry(registryEntries)"));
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


test("reconciliation is a toggle inside the existing transaction form with no second panel", () => {
  const html = read("index.html");
  const addStart = html.indexOf('<section class="screen" id="addScreen"');
  const accountsStart = html.indexOf('<section class="screen" id="accountsScreen"', addStart);
  const addScreen = html.slice(addStart, accountsStart);
  const formStart = addScreen.indexOf('<form id="transactionForm"');
  const formEnd = addScreen.indexOf("</form>", formStart);
  const toggle = addScreen.indexOf('id="reconciliationMode"');

  assert.ok(addStart >= 0 && accountsStart > addStart);
  assert.ok(formStart >= 0 && formEnd > formStart);
  assert.ok(toggle > formStart && toggle < formEnd);
  assert.doesNotMatch(html, /id="reconciliationPanel"|id="reconcileAccount"|id="reconcileDigitalCount"|id="reconcileDenominations"|id="reconcileDialog"|id="reconcileForm"/);
});

test("reconciliation uses shared correction arithmetic and ordinary transaction persistence", () => {
  const app = read("src/app.ts");
  const controller = read("src/reconciliation-controller.ts");
  const storage = read("src/storage.ts");

  assert.match(app, /buildReconciliationCorrection/);
  assert.match(app, /updateReconciliationPreview/);
  assert.match(app, /transactionController\.createTransaction/);
  assert.doesNotMatch(app, /reconciliationControllerFunctions\.open|reconciliationControllerFunctions\.handleAction|addReconciliationCorrection/);
  assert.match(controller, /buildCorrectionMovement/);
  assert.match(controller, /parseDigitalCents/);
  assert.doesNotMatch(controller, /Dependencies|pendingCorrection|reconcileAccount|reconciliationPanel|addCorrection\(/);
  assert.doesNotMatch(storage, /applyReconciliation|prepareReconciliationAdjustment|type:\s*"reconciliation"/);
});

test("the unified transaction release advances the PWA cache", () => {
  for (const content of [read("src/service-worker.ts"), read("service-worker.js")]) {
    assert.match(content, /wallet-money-tracker-v78/);
  }
});


test("the partition manager adapter delegates create, type, and visibility to its typed controller", () => {
  const html = read("index.html");
  const app = read("src/app.ts");
  const controller = read("src/partition-management-controller.ts");

  assert.ok(html.indexOf("./js/partition-management-controller.js") < html.indexOf("./js/app.js"));
  assert.match(app, /partitionManagementControllerFunctions\.createManagedPartition/);
  assert.match(app, /partitionManagementControllerFunctions\.updateManagedPartitionType/);
  assert.match(app, /partitionManagementControllerFunctions\.toggleManagedPartitionVisibility/);
  assert.match(app, /addEventListener\("click", createManagedPartition\)/);
  assert.match(app, /if \(select\) updateManagedPartitionType\(select\)/);
  assert.match(app, /if \(visibilityButton\) toggleManagedPartitionVisibility\(visibilityButton\)/);
  assert.match(controller, /export async function createManagedPartition/);
  assert.match(controller, /export async function updateManagedPartitionType/);
  assert.match(controller, /export async function toggleManagedPartitionVisibility/);
});
