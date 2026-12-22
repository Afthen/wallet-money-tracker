const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { firefox } = require("playwright");

const root = path.resolve(__dirname, "..");
const types = {
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml"
};

async function choosePartition(page, name) {
  const select = page.locator("#movementRows .account-input").first();
  const options = await select.locator("option").evaluateAll(items => items.map(option => option.value));
  if (options.includes(name)) {
    await select.selectOption(name);
    if (await select.inputValue() !== name) throw new Error("Could not select existing partition: " + name);
    return;
  }
  const card = page.locator("#movementRows .movement-card").first();
  await card.locator(".new-partition-button").click();
  await card.locator(".new-partition-input").fill(name);
  await card.locator(".confirm-new-partition").click();
  if (await select.inputValue() !== name) throw new Error("Could not create/select partition: " + name);
}

const openHomeScreen = async page => {
  const dialog = page.locator("#addDialog");
  if (await dialog.evaluate(element => element.open)) {
    const close = page.locator("#closeAddButton");
    if (await close.isVisible()) {
      await close.click().catch(() => {});
      await dialog.waitFor({ state: "hidden", timeout: 5000 }).catch(async () => {
        if (await dialog.evaluate(element => element.open)) await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
      });
    } else {
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    }
  }
  if (!(await page.locator("#dashboardScreen").evaluate(element => element.classList.contains("active")))) {
    const activeScreen = await page.locator(".screen.active").getAttribute("id");
    const back = activeScreen ? page.locator("#" + activeScreen + " .back-to-overview") : page.locator(".back-to-overview:visible").first();
    if (!(await back.count())) throw new Error("The current screen has no contextual route back to Overview.");
    await back.click();
    await page.locator("#dashboardScreen.active").waitFor({ state: "visible" });
  }
};
const openHistoryScreen = async page => {
  await openHomeScreen(page);
  await page.locator("#openHistoryButton").click();
};
const openAddDialog = async page => {
  await openHistoryScreen(page);
  await page.locator("#openAddFromHistoryButton").click();
};
const openPartitionsScreen = async page => {
  await openHomeScreen(page);
  await page.locator("#openAllPartitionsButton").click();
};

async function captureWalletAccountingSnapshot(page) {
  return page.evaluate(async () => {
    const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
    const transactions = await WalletStorage.getAllTransactions();
    const partitions = await WalletStorage.getPartitions();
    const summaries = await WalletStorage.getAccountSummaries();
    const derivedAccounts = summaries.map(summary => {
      const cashCents = summary.counts.reduce((sum, count, index) => sum + count * denominations[index] * 100, 0);
      return {
        account: summary.account,
        cashCents,
        digitalCents: summary.digitalCents,
        totalCents: cashCents + summary.digitalCents,
        transactionCount: summary.transactionCount
      };
    });
    const ledgerPositions = new Map();
    transactions.forEach(transaction => transaction.entries.forEach(entry => {
      const position = ledgerPositions.get(entry.account) || { account: entry.account, cashCents: 0, digitalCents: 0 };
      (entry.counts || []).forEach((count, index) => {
        position.cashCents += count * denominations[index] * 100;
      });
      position.digitalCents += Math.round(Number(entry.digital || 0) * 100);
      ledgerPositions.set(entry.account, position);
    }));
    const ledgerDerivedAccounts = [...ledgerPositions.values()]
      .map(position => ({ ...position, totalCents: position.cashCents + position.digitalCents }))
      .sort((a, b) => a.account.localeCompare(b.account));
    const summariesByAccount = new Map(derivedAccounts.map(account => [account.account, account]));
    const ledgerSummaryConsistent = ledgerDerivedAccounts.every(position => {
      const summary = summariesByAccount.get(position.account);
      return Boolean(summary) && summary.cashCents === position.cashCents &&
        summary.digitalCents === position.digitalCents && summary.totalCents === position.totalCents;
    });
    return {
      transactions,
      transactionCount: transactions.length,
      partitions,
      summaries,
      derivedAccounts,
      ledgerDerivedAccounts,
      ledgerSummaryConsistent,
      walletTotalCents: derivedAccounts.reduce((sum, account) => sum + account.totalCents, 0),
      ledgerDerivedWalletTotalCents: ledgerDerivedAccounts.reduce((sum, account) => sum + account.totalCents, 0)
    };
  });
}

async function verifyPartitionManagementFlows(browser, baseUrl) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(baseUrl);
    await page.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    // #totalBalance can render before async storage hydration and nav handlers finish.
    // Wait for the initial movement card, which is created only after app initialization.
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });

    // Reconciliation now lives in the Add transaction draft; it never mutates the ledger by itself.
    await openAddDialog(page);
    await choosePartition(page, "Physical Wallet");
    await page.locator("#dateInput").fill("2026-01-02");
    await page.locator('#movementRows [data-denom="1"]').first().fill("1");
    await page.locator("#movementRows .digital-input").first().fill("0");
    await page.locator("#descriptionInput").fill("Synthetic physical opening balance");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("1.00"), null, { timeout: 10000 });
    if (await page.locator("#movementRows .account-input").first().inputValue() !== "Physical Wallet") {
      throw new Error("The next transaction did not default to the most-used active partition.");
    }

    await openPartitionsScreen(page);
    await openAddDialog(page);
    await page.locator("#reconciliationMode").check();
    if (!(await page.locator("#reconciliationMode").isChecked())) {
      throw new Error("The all-partitions reconcile action did not enable the shared transaction form mode.");
    }
    const physicalRow = page.locator("#movementRows .movement-card").first();
    await physicalRow.locator(".account-input").selectOption("Physical Wallet");
    for (const input of await physicalRow.locator("[data-denom]").all()) await input.fill("0");
    await physicalRow.locator('[data-denom="1"]').fill("2");
    await physicalRow.locator(".digital-input").fill("0");
    const physicalPreview = await physicalRow.locator(".movement-amount").innerText();
    if (!physicalPreview.includes("Expected ₱1.00") ||
        !physicalPreview.includes("Counted ₱2.00") ||
        !physicalPreview.includes("Difference: +₱1.00")) {
      throw new Error("Physical reconciliation did not preview the ledger/count/difference values: " + physicalPreview);
    }
    const physicalBeforeDraft = await captureWalletAccountingSnapshot(page);
    if (!physicalBeforeDraft.ledgerSummaryConsistent) throw new Error("Physical account summaries do not match ledger-derived balances before reconciliation.");
    const physicalAfterDraft = await captureWalletAccountingSnapshot(page);
    if (JSON.stringify(physicalAfterDraft) !== JSON.stringify(physicalBeforeDraft)) {
      throw new Error("Physical reconciliation preview changed the ledger before the transaction was saved.");
    }
    await page.reload();
    await page.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    await openPartitionsScreen(page);
    await page.locator("#managePartitionsButton").click();
    await page.locator("#newPartitionName").fill("E2E Digital Wallet");
    await page.locator("#newPartitionType").selectOption("digital");
    await page.locator("#createPartitionButton").click();
    await page.waitForFunction(() => [...document.querySelectorAll(".partition-manager-row")].some(row => row.textContent.includes("E2E Digital Wallet")), null, { timeout: 10000 });
    await page.locator("#closePartitionManager").click();
    await openAddDialog(page);
    await choosePartition(page, "E2E Digital Wallet");
    await page.locator("#dateInput").fill("2026-01-01");
    await page.locator("#movementRows .digital-input").first().fill("125.50");
    await page.locator("#descriptionInput").fill("Synthetic digital opening balance");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("126.50"), null, { timeout: 10000 });
    const initialRegistry = await page.evaluate(() => WalletStorage.getPartitions());
    const digital = initialRegistry.find(item => item.displayName === "E2E Digital Wallet");
    if (!digital || digital.type !== "digital" || digital.isHidden !== false) {
      throw new Error("A new digital partition was not persisted before its first movement.");
    }
    if (await page.locator("#movementRows .account-input").first().inputValue() !== "Physical Wallet") {
      throw new Error("Latest partition activity did not take precedence over the larger current balance.");
    }
    if (!(await page.locator("#movementRows .partition-type-field").first().isHidden())) {
      throw new Error("Partition type controls must be hidden outside partition management.");
    }

    await openAddDialog(page);
    await page.locator("#movementRows .account-input").first().waitFor({ state: "visible", timeout: 10000 });
    await choosePartition(page, "E2E Digital Wallet");
    await page.locator('#movementRows [data-denom="1"]').first().evaluate(input => { input.value = "1"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.locator("#movementRows .digital-input").first().fill("0");
    await page.locator("#descriptionInput").fill("Rejected incompatible cash movement");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#formError")?.textContent.includes("Digital partitions cannot contain physical cash movements"), null, { timeout: 10000 });
    const afterRejectedMovement = await page.evaluate(() => WalletStorage.getTransactionCount());
    if (afterRejectedMovement !== 2) throw new Error("An incompatible movement changed the ledger.");

    await page.locator("#closeAddButton").click();
    await page.locator("#addDialog").waitFor({ state: "hidden" });
    await openPartitionsScreen(page);
    await openAddDialog(page);
    await page.locator("#reconciliationMode").check();
    if (!(await page.locator("#reconciliationMode").isChecked())) {
      throw new Error("Digital reconciliation did not enable the shared transaction form mode.");
    }
    const reconciliationDigitalRow = page.locator("#movementRows .movement-card").first();
    await reconciliationDigitalRow.locator(".account-input").selectOption("E2E Digital Wallet");
    for (const input of await reconciliationDigitalRow.locator("[data-denom]").all()) await input.fill("0");
    await reconciliationDigitalRow.locator(".digital-input").fill("125.50");
    const balancedDigitalPreview = await reconciliationDigitalRow.locator(".movement-amount").innerText();
    if (!balancedDigitalPreview.includes("Expected ₱125.50") ||
        !balancedDigitalPreview.includes("Counted ₱125.50") ||
        !balancedDigitalPreview.includes("Difference: ₱0.00")) {
      throw new Error("Digital reconciliation did not identify an exact balance: " + balancedDigitalPreview);
    }
    const transactionCountBeforeNoop = await page.evaluate(() => WalletStorage.getTransactionCount());
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#formError")?.textContent.includes("All selected partitions already match"), null, { timeout: 10000 });
    if (await page.evaluate(() => WalletStorage.getTransactionCount()) !== transactionCountBeforeNoop) {
      throw new Error("A zero-difference reconciliation created an empty transaction.");
    }
    await reconciliationDigitalRow.locator(".digital-input").fill("125.51");
    const positiveDigitalPreview = await reconciliationDigitalRow.locator(".movement-amount").innerText();
    if (!positiveDigitalPreview.includes("Difference: +₱0.01")) {
      throw new Error("Digital reconciliation did not preview the exact one-cent difference: " + positiveDigitalPreview);
    }
    await reconciliationDigitalRow.locator(".digital-input").fill("125.501");
    if (await reconciliationDigitalRow.locator(".movement-value").innerText() !== "Check amounts") {
      throw new Error("Digital reconciliation accepted fractional cents.");
    }
    await reconciliationDigitalRow.locator(".digital-input").fill("125.51");
    const digitalBeforeDraft = await captureWalletAccountingSnapshot(page);
    if (!digitalBeforeDraft.ledgerSummaryConsistent) throw new Error("Digital account summaries do not match ledger-derived balances before reconciliation.");
    const digitalAfterDraft = await captureWalletAccountingSnapshot(page);
    if (JSON.stringify(digitalAfterDraft) !== JSON.stringify(digitalBeforeDraft)) {
      throw new Error("Digital reconciliation preview changed the ledger before the transaction was saved.");
    }
    await page.reload();
    await page.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    // Reload creates a fresh page realm; reinstall the controller spy after the
    // final reload so subsequent lifecycle actions are measured in this realm.
    await page.evaluate(() => {
      const controller = globalThis.WalletPartitionManagementController;
      if (!controller) throw new Error("Partition management controller was not loaded after the reconciliation reload.");
      const calls = { create: 0, updateType: 0, visibility: 0 };
      const wrap = (method, key) => {
        const original = controller[method];
        if (typeof original !== "function") throw new Error("Missing partition controller method after reconciliation reload: " + method);
        controller[method] = (...args) => {
          calls[key] += 1;
          return original(...args);
        };
      };
      wrap("createManagedPartition", "create");
      wrap("updateManagedPartitionType", "updateType");
      wrap("toggleManagedPartitionVisibility", "visibility");
      globalThis.__partitionManagementControllerCalls = calls;
    });
    await openPartitionsScreen(page);
    await page.locator("#managePartitionsButton").click();
    const digitalRow = page.locator(".partition-manager-row").filter({ hasText: "E2E Digital Wallet" });
    await digitalRow.locator("[data-toggle-partition-hidden]").click();
    await page.waitForFunction(() => document.querySelector("#allAccounts .hidden-partitions")?.textContent.includes("E2E Digital Wallet"), null, { timeout: 10000 });
    if (!(await page.locator("#accountNameList option[value='E2E Digital Wallet']").count())) {
      throw new Error("A hidden partition disappeared from movement/history discovery.");
    }
    if (await page.locator('#accountGrid [data-open-partition="E2E Digital Wallet"]').count()) {
      throw new Error("A hidden partition remained in the active overview.");
    }
    await digitalRow.locator("[data-toggle-partition-hidden]").click();
    await page.waitForFunction(() => Boolean(document.querySelector('#accountGrid [data-open-partition="E2E Digital Wallet"]')), null, { timeout: 10000 });
    await digitalRow.locator("[data-toggle-partition-hidden]").click();
    await page.waitForFunction(() => document.querySelector("#allAccounts .hidden-partitions")?.textContent.includes("E2E Digital Wallet"), null, { timeout: 10000 });
    const hiddenTotal = await page.locator("#totalBalance").textContent();
    if (!hiddenTotal.includes("126.50")) throw new Error("Hiding a partition changed the wallet aggregate.");
    await page.locator("#closePartitionManager").click();
    await openHistoryScreen(page);
    const hiddenAccountKey = await page.evaluate(() => WalletDomain.canonicalPartitionKey("E2E Digital Wallet"));
    if (!(await page.locator('#accountFilters [data-account="' + hiddenAccountKey + '"]').count())) {
      throw new Error("A hidden partition disappeared from the history filters.");
    }
    await openPartitionsScreen(page);

    await openAddDialog(page);
    await choosePartition(page, "E2E Digital Wallet");
    await page.locator("#movementRows .digital-input").first().fill("1.00");
    await page.locator("#descriptionInput").fill("Synthetic hidden partition reactivation");
    await page.locator("#movementRows [data-denom]").evaluateAll(inputs => {
      inputs.forEach(input => { input.value = "0"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    });
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("127.50"), null, { timeout: 10000 });
    await openPartitionsScreen(page);
    await page.waitForFunction(() => document.querySelector("#allAccounts .hidden-partitions")?.textContent.includes("E2E Digital Wallet"), null, { timeout: 10000 });
    if (await page.locator('#accountGrid [data-open-partition="E2E Digital Wallet"]').count()) {
      throw new Error("A hidden partition became visible after reactivation.");
    }
    await page.locator("#managePartitionsButton").click();
    const reactivatedRow = page.locator(".partition-manager-row").filter({ hasText: "E2E Digital Wallet" });
    await reactivatedRow.locator("[data-partition-type]").selectOption("physical");
    await page.waitForFunction(() => document.querySelector("#partitionManagerError")?.textContent.includes("exclude a non-zero"), null, { timeout: 10000 });
    if (await reactivatedRow.locator("[data-partition-type]").inputValue() !== "digital") {
      throw new Error("A restrictive partition type change was not rolled back.");
    }

    await page.locator("#newPartitionName").fill("Mixed Wallet");
    await page.locator("#newPartitionType").selectOption("mixed");
    await page.locator("#createPartitionButton").click();
    await page.waitForFunction(() => [...document.querySelectorAll(".partition-manager-row")].some(row => row.textContent.includes("Mixed Wallet")), null, { timeout: 10000 });
    await page.locator("#closePartitionManager").click();
    if (!(await page.locator('#accountGrid [data-open-partition="Mixed Wallet"]').count())) {
      throw new Error("An explicitly created empty partition was not visible before its first movement.");
    }
    await openAddDialog(page);
    await choosePartition(page, "Mixed Wallet");
    await page.locator("#movementRows [data-denom=" + '"1"' + "]").first().fill("1");
    await page.locator("#movementRows .digital-input").first().fill("5.50");
    await page.locator("#descriptionInput").fill("Synthetic mixed movement");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("134.00"), null, { timeout: 10000 });

    await openHomeScreen(page);
    await page.locator('#accountGrid [data-open-partition="Mixed Wallet"]').click();
    await openAddDialog(page);
    await page.locator("#reconciliationMode").check();
    await page.locator("#movementRows .account-input").first().selectOption("Mixed Wallet");
    const mixedRow = page.locator("#movementRows .movement-card").first();
    if (!(await page.locator("#reconciliationMode").isChecked()) ||
        await mixedRow.locator(".account-input").inputValue() !== "Mixed Wallet" ||
        await page.locator("#addScreen").isHidden()) {
      throw new Error("Partition reconciliation must activate the same transaction editor and retain its selected partition.");
    }
    await mixedRow.locator("[data-denom]").evaluateAll(inputs => {
      inputs.forEach(input => { input.value = "0"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    });
    await mixedRow.locator('[data-denom="1"]').fill("1");
    await mixedRow.locator(".digital-input").fill("5.51");
    const mixedPreview = await mixedRow.locator(".movement-amount").innerText();
    if (!mixedPreview.includes("Expected ₱6.50") ||
        !mixedPreview.includes("Counted ₱6.51") ||
        !mixedPreview.includes("Difference: +₱0.01")) {
      throw new Error("Mixed reconciliation did not compare cash and digital composition in the shared row: " + mixedPreview);
    }
    const mixedBeforeReconciliation = await captureWalletAccountingSnapshot(page);
    if (!mixedBeforeReconciliation.ledgerSummaryConsistent) throw new Error("Mixed account summaries do not match ledger-derived balances before reconciliation.");
    const mixedAfterReconciliation = await captureWalletAccountingSnapshot(page);
    if (JSON.stringify(mixedAfterReconciliation) !== JSON.stringify(mixedBeforeReconciliation)) {
      throw new Error("Reconciliation preview mutated ledger transactions, partition metadata, derived balances, or wallet aggregate.");
    }

    await page.locator("#descriptionInput").fill("Balance reconciliation");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(async () => {
      const records = await WalletStorage.getAllTransactions();
      return records.some(record => record.description === "Balance reconciliation") ||
        Boolean(document.querySelector("#formError")?.textContent);
    }, null, { timeout: 10000 });
    const reconciliationSaveState = await page.evaluate(async () => ({
      error: document.querySelector("#formError")?.textContent || "",
      records: (await WalletStorage.getAllTransactions()).filter(record => record.description === "Balance reconciliation")
    }));
    if (reconciliationSaveState.error) {
      throw new Error("Mixed reconciliation could not be saved through the standard transaction form: " + reconciliationSaveState.error);
    }
    if (!reconciliationSaveState.records.some(record =>
      record.entries.some(entry => entry.account === "mixed wallet" && Math.round(Number(entry.digital) * 100) === 1))) {
      throw new Error("The saved mixed reconciliation did not persist its one-cent correction movement: " + JSON.stringify(reconciliationSaveState.records));
    }
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("134.01"), null, { timeout: 10000 });
    const mixedAfterSave = await captureWalletAccountingSnapshot(page);
    const correctionTransaction = mixedAfterSave.transactions.find(record => record.description === "Balance reconciliation");
    const saveDiagnostics = {
      before: {
        transactionCount: mixedBeforeReconciliation.transactionCount,
        walletTotalCents: mixedBeforeReconciliation.walletTotalCents,
        accounts: mixedBeforeReconciliation.derivedAccounts
      },
      after: {
        transactionCount: mixedAfterSave.transactionCount,
        walletTotalCents: mixedAfterSave.walletTotalCents,
        ledgerDerivedWalletTotalCents: mixedAfterSave.ledgerDerivedWalletTotalCents,
        ledgerSummaryConsistent: mixedAfterSave.ledgerSummaryConsistent,
        accounts: mixedAfterSave.derivedAccounts
      },
      correctionTransaction
    };
    if (!mixedAfterSave.ledgerSummaryConsistent ||
        mixedAfterSave.transactionCount !== mixedBeforeReconciliation.transactionCount + 1 ||
        mixedAfterSave.walletTotalCents !== mixedBeforeReconciliation.walletTotalCents + 1 ||
        !correctionTransaction ||
        !correctionTransaction.entries.some(entry => entry.account === "mixed wallet" && entry.displayName === "Mixed Wallet" && Math.round(Number(entry.digital) * 100) === 1)) {
      throw new Error("Saving reconciliation must persist one ordinary one-cent movement and keep ledger-derived balances consistent: " + JSON.stringify(saveDiagnostics));
    }

    const finalState = await page.evaluate(async () => ({
      transactionCount: await WalletStorage.getTransactionCount(),
      partitions: await WalletStorage.getPartitions()
    }));
    if (finalState.transactionCount !== 5 ||
        finalState.partitions.find(item => item.displayName === "E2E Digital Wallet")?.isHidden !== true ||
        finalState.partitions.find(item => item.displayName === "Mixed Wallet")?.type !== "mixed") {
      throw new Error("Partition lifecycle changed ledger identity, hidden state, or explicit type metadata.");
    }

    const retirement = await page.evaluate(async () => {
      const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
      const zeroCounts = () => Array(denominations.length).fill(0);
      const makeRecord = (id, account, displayName, counts, digital, description = id) => ({
        id,
        date: "2026-12-14",
        description,
        createdAt: new Date().toISOString(),
        entries: [{
          account,
          displayName,
          counts,
          digital,
          amount: counts.reduce((sum, count, index) => sum + count * denominations[index], 0) + digital
        }]
      });
      const registry = await WalletStorage.createPartition("Retirement Candidate", "digital");
      await WalletStorage.updatePartition(registry.account, { isHidden: true });
      const plus = makeRecord("retirement-plus", registry.account, registry.displayName, zeroCounts(), 1);
      const minus = makeRecord("retirement-minus", registry.account, registry.displayName, zeroCounts(), -1);
      await WalletStorage.saveTransaction(plus);
      await WalletStorage.saveTransaction(minus);
      await WalletStorage.retirePartition(registry.account);
      let current = (await WalletStorage.getPartitions()).find(item => item.account === registry.account);
      if (!current?.isRetired || current.isHidden !== true) throw new Error("A zero-position partition with history was not explicitly retired while preserving its hidden preference.");
      const explicitlyReactivated = await WalletStorage.reactivatePartition(registry.account);
      if (explicitlyReactivated.isRetired || explicitlyReactivated.isHidden !== true) throw new Error("Explicit reactivation must preserve the independent hidden preference.");
      await WalletStorage.retirePartition(registry.account);
      await WalletStorage.saveTransaction({ ...plus, description: "Metadata-only edit" });
      current = (await WalletStorage.getPartitions()).find(item => item.account === registry.account);
      if (!current?.isRetired) throw new Error("A metadata-only transaction edit incorrectly reactivated a retired partition.");
      const extra = makeRecord("retirement-extra-plus", registry.account, registry.displayName, zeroCounts(), 0.5);
      const extraReverse = makeRecord("retirement-extra-minus", registry.account, registry.displayName, zeroCounts(), -0.5);
      await WalletStorage.saveTransaction(extra);
      current = (await WalletStorage.getPartitions()).find(item => item.account === registry.account);
      if (current?.isRetired) throw new Error("A genuine movement did not reactivate a retired partition.");
      await WalletStorage.saveTransaction(extraReverse);
      await WalletStorage.retirePartition(registry.account);
      current = (await WalletStorage.getPartitions()).find(item => item.account === registry.account);
      if (!current?.isRetired) throw new Error("A partition that returned to zero could not be retired again.");
      await WalletStorage.deleteTransaction(plus.id);
      current = (await WalletStorage.getPartitions()).find(item => item.account === registry.account);
      if (current?.isRetired) throw new Error("Deleting a historical movement left a non-zero retired partition hidden.");
      await WalletStorage.deleteTransaction(minus.id);
      await WalletStorage.retirePartition(registry.account);
      await WalletStorage.restoreDeletedTransaction(plus);
      current = (await WalletStorage.getPartitions()).find(item => item.account === registry.account);
      if (current?.isRetired) throw new Error("Undoing a deleted movement did not reactivate a retired partition.");
      await WalletStorage.deleteTransaction(plus.id);
      await WalletStorage.retirePartition(registry.account);
      current = (await WalletStorage.getPartitions()).find(item => item.account === registry.account);

      const removalCandidate = await WalletStorage.createPartition("Movement Removal Candidate", "physical");
      const retainedMovement = await WalletStorage.createPartition("Retained Movement", "digital");
      const removalRecord = {
        id: "retirement-removal-record",
        date: "2026-12-14",
        description: "Synthetic zero-net partition movements",
        createdAt: new Date().toISOString(),
        entries: [
          { account: removalCandidate.account, displayName: removalCandidate.displayName, counts: [1, 0, 0, 0, 0, 0, 0, 0, 0], digital: 0, amount: 1000 },
          { account: removalCandidate.account, displayName: removalCandidate.displayName, counts: [-1, 0, 0, 0, 0, 0, 0, 0, 0], digital: 0, amount: -1000 },
          { account: retainedMovement.account, displayName: retainedMovement.displayName, counts: zeroCounts(), digital: 1, amount: 1 }
        ]
      };
      await WalletStorage.saveTransaction(removalRecord);
      await WalletStorage.retirePartition(removalCandidate.account);
      await WalletStorage.saveTransaction({ ...removalRecord, entries: [removalRecord.entries[2]] });
      const removedMovementPartition = (await WalletStorage.getPartitions()).find(item => item.account === removalCandidate.account);
      if (!removedMovementPartition?.isRetired) throw new Error("Removing a zero-net historical movement spuriously reactivated its retired partition.");

      const guardCases = [
        { name: "Physical guard", type: "physical", counts: [1, 0, 0, 0, 0, 0, 0, 0, 0], digital: 0 },
        { name: "Digital guard", type: "digital", counts: zeroCounts(), digital: 1 },
        { name: "Mixed net-zero guard", type: "mixed", counts: [1, 0, 0, 0, 0, 0, 0, 0, 0], digital: -1000 }
      ];
      for (const [index, item] of guardCases.entries()) {
        const partition = await WalletStorage.createPartition(item.name, item.type);
        const record = makeRecord("retirement-guard-" + index, partition.account, partition.displayName, item.counts, item.digital);
        await WalletStorage.saveTransaction(record);
        let rejected = false;
        try { await WalletStorage.retirePartition(partition.account); }
        catch (error) {
          rejected = /Move the remaining cash and digital balance to zero/.test(error.message);
        }
        const unchanged = (await WalletStorage.getPartitions()).find(value => value.account === partition.account);
        if (!rejected || unchanged?.isRetired) throw new Error(item.name + " was retired despite a non-zero ledger position.");
        await WalletStorage.deleteTransaction(record.id);
        await WalletStorage.retirePartition(partition.account);
      }
      return {
        retiredHistoryPreserved: current?.isRetired === true,
        transactionCount: await WalletStorage.getTransactionCount(),
        partitionCount: (await WalletStorage.getPartitions()).length
      };
    });
    if (!retirement.retiredHistoryPreserved) throw new Error("Retired partition history did not remain discoverable.");

    await page.evaluate(async () => {
      const partition = await WalletStorage.createPartition("UI Retirement Candidate", "digital");
      await WalletStorage.updatePartition(partition.account, { isHidden: true });
      const record = (id, digital) => ({
        id,
        date: "2026-12-14",
        description: "UI retirement history " + id,
        createdAt: new Date().toISOString(),
        entries: [{ account: partition.account, displayName: partition.displayName, counts: Array(9).fill(0), digital, amount: digital }]
      });
      await WalletStorage.saveTransaction(record("ui-retirement-plus", 1));
      await WalletStorage.saveTransaction(record("ui-retirement-minus", -1));
      await WalletStorage.retirePartition(partition.account);
    });
    await page.reload();
    await page.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    const beforeUiLifecycle = await captureWalletAccountingSnapshot(page);
    await openPartitionsScreen(page);
    await page.locator("#managePartitionsButton").click();
    await page.locator("#partitionManagerDialog[open]").waitFor();
    const nonZeroRow = page.locator(".partition-manager-row").filter({ hasText: "E2E Digital Wallet" });
    if (!(await nonZeroRow.locator("[data-retire-partition]").isDisabled())) {
      throw new Error("A non-zero partition must not offer an enabled Retire action.");
    }
    if (!(await nonZeroRow.getByText("Move balance to zero first").count())) {
      throw new Error("A non-zero partition must explain why retirement is unavailable.");
    }
    const uiRetiredRow = page.locator(".partition-manager-row").filter({ hasText: "UI Retirement Candidate" });
    await uiRetiredRow.locator("[data-reactivate-partition]").click();
    await page.waitForFunction(async () => {
      const item = (await WalletStorage.getPartitions()).find(value => value.displayName === "UI Retirement Candidate");
      return item?.isRetired === false && item.isHidden === true;
    }, null, { timeout: 10000 });
    const uiReactivatedRow = page.locator(".partition-manager-row").filter({ hasText: "UI Retirement Candidate" });
    if (await uiReactivatedRow.locator("[data-retire-partition]").isDisabled()) {
      throw new Error("A zero-position partition with history must be eligible for explicit retirement.");
    }
    await uiReactivatedRow.locator("[data-retire-partition]").click();
    await page.waitForFunction(async () => {
      const item = (await WalletStorage.getPartitions()).find(value => value.displayName === "UI Retirement Candidate");
      return item?.isRetired === true && item.isHidden === true;
    }, null, { timeout: 10000 });
    await page.waitForFunction(() =>
      document.querySelector("#allAccounts .retired-partitions")?.textContent.includes("UI Retirement Candidate") === true,
      null, { timeout: 10000 }
    );
    if (!(await page.locator("#allAccounts .retired-partitions").textContent()).includes("UI Retirement Candidate")) {
      throw new Error("A retired partition must remain discoverable in the Retired/history section.");
    }
    await page.locator("#closePartitionManager").click();
    await page.locator("#allAccounts .retired-partitions > summary").click();
    const retiredDetail = page.locator('#allAccounts .retired-partitions [data-open-partition]').filter({ hasText: "UI Retirement Candidate" });
    await retiredDetail.click();
    await page.locator("#partitionActivity").getByText("UI retirement history ui-retirement-plus").waitFor();
    await page.locator("#backToPartitions").click();
    await page.locator("#managePartitionsButton").click();
    const uiRetiredAgainRow = page.locator(".partition-manager-row").filter({ hasText: "UI Retirement Candidate" });
    await uiRetiredAgainRow.locator("[data-reactivate-partition]").click();
    await page.waitForFunction(async () => {
      const item = (await WalletStorage.getPartitions()).find(value => value.displayName === "UI Retirement Candidate");
      return item?.isRetired === false && item.isHidden === true;
    }, null, { timeout: 10000 });
    await page.waitForFunction(() =>
      document.querySelector("#allAccounts .hidden-partitions")?.textContent.includes("UI Retirement Candidate") === true,
      null, { timeout: 10000 }
    );
    await page.locator("#closePartitionManager").click();
    if (!(await page.locator("#allAccounts .hidden-partitions").textContent()).includes("UI Retirement Candidate")) {
      throw new Error("Reactivation must preserve the independent hidden preference.");
    }
    if ((await page.locator("#allAccounts .retired-partitions").textContent()).includes("UI Retirement Candidate")) {
      throw new Error("A reactivated partition must leave the Retired/history section.");
    }
    const afterUiLifecycle = await captureWalletAccountingSnapshot(page);
    if (JSON.stringify(beforeUiLifecycle.transactions) !== JSON.stringify(afterUiLifecycle.transactions) ||
        JSON.stringify(beforeUiLifecycle.derivedAccounts) !== JSON.stringify(afterUiLifecycle.derivedAccounts) ||
        beforeUiLifecycle.walletTotalCents !== afterUiLifecycle.walletTotalCents ||
        beforeUiLifecycle.transactionCount !== afterUiLifecycle.transactionCount ||
        !afterUiLifecycle.ledgerSummaryConsistent) {
      throw new Error("Retiring/reactivating a partition changed ledger history, derived balances, or wallet totals.");
    }
    const uiLifecyclePartition = afterUiLifecycle.partitions.find(item => item.displayName === "UI Retirement Candidate");
    if (!uiLifecyclePartition || uiLifecyclePartition.isHidden !== true || uiLifecyclePartition.isRetired !== false) {
      throw new Error("Retirement/reactivation did not preserve the partition's independent hidden preference.");
    }
    if (errors.length) throw new Error("Partition management produced browser errors: " + errors.join("; "));

  } finally {
    await context.close();
  }
}


async function verifyGoalOwnershipMigration(browser, baseUrl) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  try {
    await page.route("**/js/app.js", route => route.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
    await page.goto(baseUrl);
    await page.evaluate(async () => {
      const today = WalletDomain.localDateString(new Date());
      const target = new Date(today + "T12:00:00");
      target.setDate(target.getDate() + 1);
      const targetDate = WalletDomain.localDateString(target);
      const request = indexedDB.open("wallet-money-tracker", 5);
      const db = await new Promise((resolve, reject) => {
        request.onupgradeneeded = () => {
          const database = request.result;
          const transactions = database.createObjectStore("transactions", { keyPath: "id" });
          transactions.createIndex("byDate", "dateKey");
          transactions.createIndex("byAccountDate", "accountDateKeys", { multiEntry: true });
          transactions.createIndex("byRecent", "sortKey");
          transactions.createIndex("byGoal", "goalId");
          database.createObjectStore("metadata", { keyPath: "key" });
          database.createObjectStore("accountSummaries", { keyPath: "account" });
          database.createObjectStore("partitions", { keyPath: "account" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = db.transaction(["transactions", "metadata", "accountSummaries", "partitions"], "readwrite");
      const keyPart = value => Array.from(value).map(character => character.charCodeAt(0).toString(16).padStart(4, "0")).join("");
      const entries = [
        { account: "wallet", displayName: "Wallet", counts: Array(9).fill(0), digital: -5, amount: -5 },
        { account: "savings", displayName: "Savings", counts: Array(9).fill(0), digital: 5, amount: 5 }
      ];
      tx.objectStore("transactions").put({
        id: "legacy-goal-transfer", date: today, dateKey: today, description: "Goal top-up: Old display name",
        entries, createdAt: new Date().toISOString(), sortKey: "1|" + new Date().toISOString(),
        accountDateKeys: ["wallet", "savings"].map(account => keyPart(account) + "|" + today),
        goalId: "legacy-goal", goalOccurrenceKeys: [today], goalContributionAmountCents: 500
      });
      tx.objectStore("metadata").put({ key: "transactionCount", value: 1 });
      tx.objectStore("metadata").put({ key: "savingsGoals", value: [{
        id: "legacy-goal", name: "Old display name", targetCents: 5000, targetDate,
        savingsPartition: "savings", schedule: { frequency: "none" }, preferredCents: 0,
        reminderTime: "09:00", createdDate: today, paused: false
      }] });
      tx.objectStore("accountSummaries").put({ account: "wallet", displayName: "Wallet", counts: Array(9).fill(0), digitalCents: -500, transactionCount: 1 });
      tx.objectStore("accountSummaries").put({ account: "savings", displayName: "Savings", counts: Array(9).fill(0), digitalCents: 500, transactionCount: 1 });
      tx.objectStore("partitions").put({ account: "wallet", displayName: "Wallet", type: "digital", isHidden: false, isRetired: false });
      tx.objectStore("partitions").put({ account: "savings", displayName: "Savings", type: "digital", isHidden: false, isRetired: false });
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error("Could not seed v5 goal migration."));
        tx.onabort = () => reject(tx.error || new Error("v5 goal migration seed was aborted."));
      });
      db.close();
    });
    await page.unroute("**/js/app.js");
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#accountGrid")?.textContent.includes("Savings"), null, { timeout: 10000 });
    const migrated = await page.evaluate(async () => {
      const request = indexedDB.open("wallet-money-tracker");
      const db = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = db.transaction(["transactions", "metadata", "partitions"], "readonly");
      const record = await new Promise((resolve, reject) => {
        const read = tx.objectStore("transactions").get("legacy-goal-transfer");
        read.onsuccess = () => resolve(read.result);
        read.onerror = () => reject(read.error);
      });
      const partition = await new Promise((resolve, reject) => {
        const read = tx.objectStore("partitions").get("savings");
        read.onsuccess = () => resolve(read.result);
        read.onerror = () => reject(read.error);
      });
      const metadata = await new Promise((resolve, reject) => {
        const read = tx.objectStore("metadata").get("savingsGoals");
        read.onsuccess = () => resolve(read.result);
        read.onerror = () => reject(read.error);
      });
      const goalIndexExists = tx.objectStore("transactions").indexNames.contains("byGoal");
      db.close();
      return { version: db.version, record, partition, metadata, goalIndexExists };
    });
    if (migrated.version !== 6 || migrated.metadata || migrated.goalIndexExists) throw new Error("v5 goal migration must remove the legacy collection and goal-specific index.");
    if (migrated.partition.displayName !== "Savings" || migrated.partition.goal?.targetCents !== 5000 || migrated.partition.goal?.name) throw new Error("Legacy goal settings must migrate onto the existing partition without replacing its name.");
    if (migrated.record.goalId || migrated.record.goalOccurrenceKeys || migrated.record.goalContributionAmountCents || migrated.record.entries[1].digital !== 5) throw new Error("Goal migration must preserve ordinary ledger entries while stripping goal-only transaction metadata.");
    await page.locator("#openGoalsButton").click();
    await page.locator("#goalList .goal-card").getByText("Savings").waitFor({ state: "visible", timeout: 10000 });
    if (!(await page.locator("#goalList .goal-card").innerText()).includes("₱5.00")) throw new Error("Migrated goal progress must equal the existing partition balance.");
  } finally {
    await context.close();
  }
}

async function verifyGoalFlows(browser, baseUrl) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(baseUrl);
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    const seed = await page.evaluate(async () => {
      const source = await WalletStorage.createPartition("Goal E2E Source", "mixed");
      const backup = await WalletStorage.createPartition("Goal E2E Backup", "mixed");
      const savings = await WalletStorage.createPartition("Goal E2E Savings", "mixed");
      const otherGoal = await WalletStorage.createPartition("Goal E2E Other", "mixed");
      const date = WalletDomain.localDateString(new Date());
      const tomorrowDate = new Date(date + "T12:00:00");
      tomorrowDate.setDate(tomorrowDate.getDate() + 1);
      const targetDate = WalletDomain.localDateString(tomorrowDate);
      await WalletStorage.setPartitionGoal(otherGoal.account, { targetCents: 100000, targetDate, schedule: { frequency: "none" }, preferredCents: 0, reminderTime: "09:00", createdDate: date, paused: false });
      const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
      const seedTransaction = WalletDomain.createTransactionRecord(
        "goal-e2e-seed-" + Date.now(), date, "Goal E2E seed",
        [{ account: source.account, displayName: source.displayName, counts: [1,0,0,0,0,0,0,0,0], digital: 1000 }],
        new Date().toISOString(), denominations
      );
      await WalletStorage.saveTransaction(seedTransaction);
      return { source: source.account, backup: backup.account, savings: savings.account, otherGoal: otherGoal.account, date, targetDate };
    });
    await page.reload();
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    await page.locator("#openGoalsButton").click();
    await page.locator("#goalsScreen").waitFor({ state: "visible", timeout: 10000 });
    const goalFormDetails = page.locator("#goalFormDetails");
    if (!(await goalFormDetails.evaluate(element => element.open))) await goalFormDetails.locator("> summary").click();
    await page.locator("#goalSavingsPartition").selectOption(seed.savings);
    await page.locator("#goalTargetAmount").fill("2000");
    await page.locator("#goalTargetDate").fill(seed.targetDate);
    await page.locator("#goalFrequency").selectOption("daily");
    await page.locator("#goalPreferredAmount").fill("1000");
    await page.locator("#goalReminderTime").fill("00:00");
    await page.locator("#goalForm button[type='submit']").click();
    await page.locator("#goalList .goal-card").first().waitFor({ state: "visible", timeout: 10000 });
    if (await page.locator("#goalList .goal-card").count() !== 2) throw new Error("Multiple goal-enabled partitions must coexist in the Goals view.");
    const configured = await page.evaluate(async account => (await WalletStorage.getPartitions()).find(partition => partition.account === account), seed.savings);
    if (!configured?.goal || configured.goal.targetCents !== 200000) throw new Error("Goal configuration must be stored on the selected partition.");
    const goalCard = page.locator('[data-goal-partition="' + seed.savings + '"]');
    await goalCard.locator("button[data-goal-action='edit']").click();
    await page.locator("#goalPreferredAmount").fill("900");
    await page.locator("#goalForm button[type='submit']").click();
    await page.waitForFunction(async account => (await WalletStorage.getPartitions()).find(item => item.account === account)?.goal?.preferredCents === 90000, seed.savings);
    await goalCard.locator("button[data-goal-action='edit']").click();
    await page.locator("#goalPreferredAmount").fill("1000");
    await page.locator("#goalForm button[type='submit']").click();
    await page.waitForFunction(async account => (await WalletStorage.getPartitions()).find(item => item.account === account)?.goal?.preferredCents === 100000, seed.savings);
    await page.locator("#goalsScreen .back-to-overview").click();
    await page.locator("#accountGrid").getByText("Goal · 0% of ₱2,000.00").waitFor({ state: "visible" });
    await page.locator("#accountGrid").locator('[data-open-partition="Goal E2E Savings"]').click();
    if (!(await page.locator("#partitionTypeBadge").innerText()).includes("Goal")) throw new Error("Goal-enabled partitions must retain their ordinary partition detail with a goal marker.");
    await page.locator("#partitionDetailScreen .back-to-overview").click();
    await page.locator("#openGoalsButton").click();
    await goalCard.locator("button[data-goal-action='pause']").click();
    await page.locator("#goalsScreen .back-to-overview").click();
    if (await page.locator("#goalReminder").isVisible()) throw new Error("Pausing a goal must suppress its reminder.");
    await page.locator("#openGoalsButton").click();
    await page.locator('[data-goal-partition="' + seed.savings + '"]').locator("button[data-goal-action='pause']").click();
    await page.locator("#goalsScreen .back-to-overview").click();
    await page.locator("#goalReminder").waitFor({ state: "visible", timeout: 10000 });

    await page.locator('#goalReminder button[data-goal-action="remind"]').click();
    await page.locator("#goalContributionDialog[open]").waitFor({ state: "visible" });
    if (await page.locator("#goalContributionSource option").count() !== 3) throw new Error("Goal contributions must support multiple source partitions, including another goal-enabled partition.");
    await page.locator("#goalContributionSource").selectOption(seed.source);
    await page.locator("#cancelGoalContribution").click();
    if (!(await page.locator("#goalReminder").isVisible())) throw new Error("Closing the contribution dialog must not dismiss a due goal reminder.");
    await page.locator('#goalReminder button[data-goal-action="remind"]').click();
    await page.locator("#goalContributionSource").selectOption(seed.source);
    await page.locator("#goalContributionMode").selectOption("cash");
    if (await page.locator('[data-goal-denomination="0"]').inputValue() !== "1") throw new Error("The cash suggestion should preserve the ₱1,000 denomination.");
    await page.locator("#goalContributionForm button[type='submit']").click();
    await page.waitForFunction(() => !document.getElementById("goalContributionDialog")?.open);
    if (await page.locator("#goalReminder").isVisible()) {
      const reminderDebug = await page.evaluate(async account => {
        const partition = (await WalletStorage.getPartitions()).find(item => item.account === account);
        const range = partition?.goal ? await WalletStorage.getTransactionsByDateRange(partition.goal.createdDate, partition.goal.targetDate, account, 100) : { records: [] };
        const all = (await WalletStorage.getAllTransactions()).filter(tx => (tx.entries || []).some(entry => entry.account === account));
        const dates = partition?.goal ? WalletDomain.goalOccurrenceDates(partition.goal.createdDate, partition.goal.targetDate, partition.goal.schedule) : [];
        const summary = (await WalletStorage.getAccountSummaries()).find(item => item.account === account);
        return {
          goal: partition?.goal,
          records: range.records.map(tx => ({ date: tx.date, dateKey: WalletDomain.transactionDateKey(tx.date), entries: tx.entries.map(entry => ({ account: entry.account, counts: entry.counts, digital: entry.digital })) })),
          all: all.map(tx => ({ date: tx.date, dateKey: WalletDomain.transactionDateKey(tx.date), entries: tx.entries.map(entry => ({ account: entry.account, counts: entry.counts, digital: entry.digital })) })),
          dates,
          balance: summary,
          reminder: document.getElementById("goalReminder")?.textContent
        };
      }, seed.savings);
      throw new Error("A recorded ordinary transfer must satisfy the current scheduled occurrence: " + JSON.stringify(reminderDebug));
    }
    await page.locator("#accountGrid").getByText("Goal · 50% of ₱2,000.00").waitFor({ state: "visible" });

    await page.locator("#openGoalsButton").click();
    await page.locator('[data-goal-partition="' + seed.savings + '"]').locator("button[data-goal-action='contribute']").click();
    await page.locator("#goalContributionSource").selectOption(seed.source);
    await page.locator("#goalContributionMode").selectOption("digital");
    await page.locator("#goalContributionAmount").fill("1000");
    await page.locator("#goalContributionForm button[type='submit']").click();
    await page.waitForFunction(() => !document.getElementById("goalContributionDialog")?.open);
    await goalCard.getByText("Complete").waitFor({ state: "visible" });
    await page.locator("#goalsScreen .back-to-overview").click();
    await page.locator("#accountGrid").getByText("Goal · 100% of ₱2,000.00").waitFor({ state: "visible" });

    const final = await page.evaluate(async seedData => {
      const partitions = await WalletStorage.getPartitions();
      const transactions = await WalletStorage.getRecentTransactionsByAccount(seedData.savings, 20);
      const summaries = await WalletStorage.getAccountSummaries();
      const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];
      const savings = summaries.find(account => account.account === seedData.savings);
      const savedCents = (savings?.counts || []).reduce((sum, count, index) => sum + count * denominations[index] * 100, 0) + Number(savings?.digitalCents || 0);
      return {
        goalCount: partitions.filter(partition => partition.goal).length,
        transactionCount: transactions.length,
        savedCents,
        legacyGoals: await WalletStorage.getMeta("savingsGoals"),
        goalIndexExists: await new Promise(resolve => { const request = indexedDB.open("wallet-money-tracker"); request.onsuccess = () => { const db = request.result; const exists = db.transaction("transactions", "readonly").objectStore("transactions").indexNames.contains("byGoal"); db.close(); resolve(exists); }; request.onerror = () => resolve(true); }),
        taggedTransactions: transactions.filter(tx => "goalId" in tx || "goalOccurrenceKeys" in tx || "goalContributionAmountCents" in tx).length,
        cashTotal: summaries.reduce((sum, account) => sum + account.counts.reduce((n, count, index) => n + count * denominations[index] * 100, 0), 0),
        digitalTotal: summaries.reduce((sum, account) => sum + account.digitalCents, 0),
        source: summaries.find(account => account.account === seedData.source),
        savings,
        partition: partitions.find(item => item.account === seedData.savings)
      };
    }, seed);
    if (final.goalCount !== 2 || final.transactionCount !== 2 || final.savedCents !== 200000 || final.goalIndexExists) throw new Error("Goal progress must equal the partition balance and no goal-only transaction index may remain.");
    if (final.legacyGoals !== undefined || final.taggedTransactions !== 0) throw new Error("Goal configuration and contributions must not retain parallel metadata or tagged ledger entries.");
    if (final.cashTotal !== 100000 || final.digitalTotal !== 100000 ||
        final.source.counts.reduce((sum, n) => sum + n, 0) !== 0 || final.source.digitalCents !== 0 ||
        final.savings.counts[0] !== 1 || final.savings.digitalCents !== 100000) {
      throw new Error("Goal contributions must transfer cash denominations and digital balance without changing wallet totals.");
    }
    await page.locator("#openHistoryButton").click();
    await page.locator("#searchInput").fill("Transfer to Goal E2E Savings");
    await page.locator("#ledgerTransactions .transaction-item").first().waitFor({ state: "visible" });
    if (await page.locator("#ledgerTransactions .transaction-item").count() !== 2) throw new Error("Goal contributions must appear as ordinary transactions in history.");
    await page.locator("#searchInput").fill("");
    await page.locator("#ledgerScreen .back-to-overview").click();
    await page.locator("#openGoalsButton").click();
    page.once("dialog", dialog => dialog.accept());
    await page.locator('[data-goal-partition="' + seed.savings + '"]').locator("button[data-goal-action='delete']").click();
    await page.waitForFunction(async account => !(await WalletStorage.getPartitions()).find(partition => partition.account === account)?.goal, seed.savings);
    const afterRemoval = await page.evaluate(async account => {
      const partitions = await WalletStorage.getPartitions();
      const summaries = await WalletStorage.getAccountSummaries();
      return { partition: partitions.find(item => item.account === account), summary: summaries.find(item => item.account === account), remainingGoals: partitions.filter(item => item.goal).length };
    }, seed.savings);
    const remainingBalance = (afterRemoval.summary?.counts || []).reduce((sum, count, index) => sum + count * [1000,500,200,100,50,20,10,5,1][index] * 100, 0) + Number(afterRemoval.summary?.digitalCents || 0);
    if (!afterRemoval.partition || afterRemoval.partition.goal || remainingBalance !== 200000 || afterRemoval.remainingGoals !== 1) throw new Error("Removing one goal presentation must preserve the ordinary partition, other goals, and complete ledger history.");
    await page.locator("#newGoalButton").click();
    await page.locator("#goalSavingsPartition").selectOption(seed.savings);
    await page.locator("#goalTargetAmount").fill("2000");
    await page.locator("#goalTargetDate").fill(seed.targetDate);
    await page.locator("#goalFrequency").selectOption("none");
    await page.locator("#goalForm button[type='submit']").click();
    await page.waitForFunction(async account => (await WalletStorage.getPartitions()).find(item => item.account === account)?.goal?.targetCents === 200000, seed.savings);
    const promotedBalance = await page.evaluate(async account => {
      const summary = (await WalletStorage.getAccountSummaries()).find(item => item.account === account);
      return (summary?.counts || []).reduce((sum, count, index) => sum + count * [1000,500,200,100,50,20,10,5,1][index] * 100, 0) + Number(summary?.digitalCents || 0);
    }, seed.savings);
    if (promotedBalance !== 200000) throw new Error("Re-enabling goal presentation must reuse the existing partition balance without creating a second ledger.");
    if (errors.length) throw new Error("Goal flows produced browser errors: " + errors.join("; "));
  } finally {
    await context.close();
  }
}
async function main() {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const target = path.resolve(root, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!target.startsWith(root + path.sep) && target !== path.join(root, "index.html")) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    fs.readFile(target, (error, content) => {
      if (error) {
        response.writeHead(404).end("Not found");
        return;
      }
      response.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream" }).end(content);
    });
  });
  await new Promise(resolve => server.listen(4174, "127.0.0.1", resolve));
  let browser;
  try {
    browser = await firefox.launch({ headless: true });
    await verifyPartitionManagementFlows(browser, "http://127.0.0.1:4174");
    await verifyGoalOwnershipMigration(browser, "http://127.0.0.1:4174");
    await verifyGoalFlows(browser, "http://127.0.0.1:4174");
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
