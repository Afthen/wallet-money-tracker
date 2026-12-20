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
    await page.locator("#totalBalance").waitFor({ state: "visible", timeout: 10000 });
    // #totalBalance can render before async storage hydration and nav handlers finish.
    // Wait for the initial movement card, which is created only after app initialization.
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });

    await page.evaluate(() => {
      const controller = globalThis.WalletPartitionManagementController;
      if (!controller) throw new Error("Partition management controller was not loaded before the app adapter.");
      const calls = { create: 0, updateType: 0, visibility: 0 };
      const wrap = (method, key) => {
        const original = controller[method];
        if (typeof original !== "function") throw new Error("Missing partition controller method: " + method);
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

    // Reconciliation now lives in the Add transaction draft; it never mutates the ledger by itself.
    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await choosePartition(page, "Physical Wallet");
    await page.locator('#movementRows [data-denom="1"]').first().fill("1");
    await page.locator("#movementRows .digital-input").first().fill("0");
    await page.locator("#descriptionInput").fill("Synthetic physical opening balance");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("1.00"), null, { timeout: 10000 });

    await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
    await page.locator("#reconcileButton").click();
    await page.locator("#reconciliationPanel").waitFor({ state: "visible" });
    await page.locator("#reconcileAccount").selectOption("physical wallet");
    const physicalCounts = await page.locator("#reconcileDenominations input").all();
    for (const input of physicalCounts) await input.fill("0");
    await page.locator('#reconcileDenominations [data-count-denom="1"]').fill("2");
    await page.waitForFunction(() => document.querySelector("#reconcileResult")?.textContent.includes("Adjustment +₱1.00"), null, { timeout: 10000 });
    const physicalBeforeDraft = await captureWalletAccountingSnapshot(page);
    if (!physicalBeforeDraft.ledgerSummaryConsistent) throw new Error("Physical account summaries do not match ledger-derived balances before reconciliation.");
    await page.locator('#reconcileResult [data-reconciliation-action="add"]').click();
    const physicalCorrection = page.locator('#movementRows [data-reconciliation-account="physical wallet"]');
    if (await physicalCorrection.locator('[data-denom="1"]').inputValue() !== "1") {
      throw new Error("The physical reconciliation correction was not added to the ordinary transaction draft.");
    }
    const physicalAfterDraft = await captureWalletAccountingSnapshot(page);
    if (JSON.stringify(physicalAfterDraft) !== JSON.stringify(physicalBeforeDraft)) {
      throw new Error("Adding a physical reconciliation correction changed the ledger before the ordinary transaction was saved.");
    }
    await page.reload();
    await page.locator("#totalBalance").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    // Reload creates a new page realm, so re-wrap the controller before measuring
    // adapter delegation in the remainder of this independent lifecycle scenario.
    await page.evaluate(() => {
      const controller = globalThis.WalletPartitionManagementController;
      if (!controller) throw new Error("Partition management controller was not loaded after reload.");
      const calls = { create: 0, updateType: 0, visibility: 0 };
      const wrap = (method, key) => {
        const original = controller[method];
        if (typeof original !== "function") throw new Error("Missing partition controller method after reload: " + method);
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

    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await choosePartition(page, "Digital Wallet");
    await page.locator("#movementRows .partition-type-input").first().selectOption("digital");
    await page.locator("#movementRows .digital-input").first().fill("125.50");
    await page.locator("#descriptionInput").fill("Synthetic digital opening balance");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("126.50"), null, { timeout: 10000 });
    const initialRegistry = await page.evaluate(() => WalletStorage.getPartitions());
    const digital = initialRegistry.find(item => item.displayName === "Digital Wallet");
    if (!digital || digital.type !== "digital" || digital.isHidden !== false) {
      throw new Error("A new digital partition was not persisted before its first movement.");
    }
    if (!(await page.locator("#movementRows .partition-type-input").first().isDisabled())) {
      throw new Error("Existing partition type selection must be locked to its registry value.");
    }

    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await page.locator("#movementRows .account-input").first().waitFor({ state: "visible", timeout: 10000 });
    await choosePartition(page, "Digital Wallet");
    await page.locator('#movementRows [data-denom="1"]').first().evaluate(input => { input.value = "1"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    await page.locator("#movementRows .digital-input").first().fill("0");
    await page.locator("#descriptionInput").fill("Rejected incompatible cash movement");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#formError")?.textContent.includes("Digital partitions cannot contain physical cash movements"), null, { timeout: 10000 });
    const afterRejectedMovement = await page.evaluate(() => WalletStorage.getTransactionCount());
    if (afterRejectedMovement !== 2) throw new Error("An incompatible movement changed the ledger.");

    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
    await page.locator("#reconcileButton").click();
    await page.locator("#reconciliationPanel").waitFor({ state: "visible" });
    await page.locator("#reconcileAccount").selectOption("digital wallet");
    await page.locator("#reconcileDigitalCount").fill("125.50");
    await page.waitForFunction(() => document.querySelector("#reconcileResult")?.textContent.includes("No adjustment needed."), null, { timeout: 10000 });
    await page.locator("#reconcileDigitalCount").fill("125.51");
    await page.waitForFunction(() => document.querySelector("#reconcileResult")?.textContent.includes("Adjustment +₱0.01"), null, { timeout: 10000 });
    await page.locator("#reconcileDigitalCount").fill("125.501");
    await page.waitForFunction(() => document.querySelector("#reconcileResult")?.textContent.includes("whole cents"), null, { timeout: 10000 });
    await page.locator("#reconcileDigitalCount").fill("125.51");
    await page.waitForFunction(() => document.querySelector("#reconcileResult")?.textContent.includes("Adjustment +₱0.01"), null, { timeout: 10000 });
    const digitalBeforeDraft = await captureWalletAccountingSnapshot(page);
    if (!digitalBeforeDraft.ledgerSummaryConsistent) throw new Error("Digital account summaries do not match ledger-derived balances before reconciliation.");
    await page.locator('#reconcileResult [data-reconciliation-action="add"]').click();
    const digitalCorrection = page.locator('#movementRows [data-reconciliation-account="digital wallet"]');
    if (await digitalCorrection.locator(".digital-input").inputValue() !== "0.01") {
      throw new Error("The digital reconciliation correction was not added to the ordinary transaction draft.");
    }
    const digitalAfterDraft = await captureWalletAccountingSnapshot(page);
    if (JSON.stringify(digitalAfterDraft) !== JSON.stringify(digitalBeforeDraft)) {
      throw new Error("Adding a digital reconciliation correction changed the ledger before the ordinary transaction was saved.");
    }
    await page.reload();
    await page.locator("#totalBalance").waitFor({ state: "visible", timeout: 10000 });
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
    await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
    await page.locator("#managePartitionsButton").click();
    const digitalRow = page.locator(".partition-manager-row").filter({ hasText: "Digital Wallet" });
    await digitalRow.locator("[data-toggle-partition-hidden]").click();
    await page.waitForFunction(() => document.querySelector("#allAccounts .hidden-partitions")?.textContent.includes("Digital Wallet"), null, { timeout: 10000 });
    if (!(await page.locator("#accountNameList option[value='Digital Wallet']").count())) {
      throw new Error("A hidden partition disappeared from movement/history discovery.");
    }
    if (await page.locator('#accountGrid [data-open-partition="Digital Wallet"]').count()) {
      throw new Error("A hidden partition remained in the active overview.");
    }
    await digitalRow.locator("[data-toggle-partition-hidden]").click();
    await page.waitForFunction(() => Boolean(document.querySelector('#accountGrid [data-open-partition="Digital Wallet"]')), null, { timeout: 10000 });
    await digitalRow.locator("[data-toggle-partition-hidden]").click();
    await page.waitForFunction(() => document.querySelector("#allAccounts .hidden-partitions")?.textContent.includes("Digital Wallet"), null, { timeout: 10000 });
    const hiddenTotal = await page.locator("#totalBalance").textContent();
    if (!hiddenTotal.includes("126.50")) throw new Error("Hiding a partition changed the wallet aggregate.");
    await page.locator("#closePartitionManager").click();
    await page.locator('.bottom-nav [data-screen="ledgerScreen"]').click();
    const hiddenAccountKey = await page.evaluate(() => WalletDomain.canonicalPartitionKey("Digital Wallet"));
    if (!(await page.locator('#accountFilters [data-account="' + hiddenAccountKey + '"]').count())) {
      throw new Error("A hidden partition disappeared from the history filters.");
    }
    await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();

    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await choosePartition(page, "Digital Wallet");
    await page.locator("#movementRows .digital-input").first().fill("1.00");
    await page.locator("#descriptionInput").fill("Synthetic hidden partition reactivation");
    await page.locator("#movementRows [data-denom]").evaluateAll(inputs => {
      inputs.forEach(input => { input.value = "0"; input.dispatchEvent(new Event("input", { bubbles: true })); });
    });
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("127.50"), null, { timeout: 10000 });
    await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
    await page.waitForFunction(() => document.querySelector("#allAccounts .hidden-partitions")?.textContent.includes("Digital Wallet"), null, { timeout: 10000 });
    if (await page.locator('#accountGrid [data-open-partition="Digital Wallet"]').count()) {
      throw new Error("A hidden partition became visible after reactivation.");
    }
    await page.locator("#managePartitionsButton").click();
    const reactivatedRow = page.locator(".partition-manager-row").filter({ hasText: "Digital Wallet" });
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
    await page.locator('.bottom-nav [data-screen="addScreen"]').click();
    await choosePartition(page, "Mixed Wallet");
    await page.locator("#movementRows [data-denom=" + '"1"' + "]").first().fill("1");
    await page.locator("#movementRows .digital-input").first().fill("5.50");
    await page.locator("#descriptionInput").fill("Synthetic mixed movement");
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("134.00"), null, { timeout: 10000 });

    await page.locator('.bottom-nav [data-screen="dashboardScreen"]').click();
    await page.locator('#accountGrid [data-open-partition="Mixed Wallet"]').click();
    await page.locator("#partitionReconcileButton").click();
    await page.locator("#reconciliationPanel").waitFor({ state: "visible" });
    if (await page.locator("#addScreen").isHidden() ||
        await page.locator("#reconcilePanelToggle").getAttribute("aria-expanded") !== "true") {
      throw new Error("Partition reconciliation must open inline inside the transaction editor.");
    }
    if (await page.locator("#reconcileCashSection").isHidden() || await page.locator("#reconcileDigitalSection").isHidden()) {
      throw new Error("Mixed reconciliation must expose both cash and digital counts.");
    }
    const alignedLayout = await page.evaluate(() => {
      const panel = document.querySelector("#reconciliationPanel");
      const cashSection = document.querySelector("#reconcileCashSection");
      const digitalSection = document.querySelector("#reconcileDigitalSection");
      const cashInputs = [...document.querySelectorAll("#reconcileDenominations [data-count-denom]")];
      const cashBottom = Math.max(...cashInputs.map(input => input.getBoundingClientRect().bottom));
      const digitalRect = digitalSection.getBoundingClientRect();
      return {
        panelHidden: panel.hidden,
        panelDisplay: getComputedStyle(panel).display,
        parentScreen: panel.parentElement?.id,
        cashInputCount: cashInputs.length,
        cashBottom,
        digitalTop: digitalRect.top,
        digitalWidth: digitalRect.width,
        panelInnerWidth: panel.clientWidth
      };
    });
    if (alignedLayout.panelHidden || alignedLayout.panelDisplay !== "grid" ||
        alignedLayout.parentScreen !== "addScreen" || alignedLayout.cashInputCount !== 9 ||
        alignedLayout.digitalTop < alignedLayout.cashBottom - 1 ||
        alignedLayout.digitalWidth < alignedLayout.panelInnerWidth * 0.8) {
      throw new Error("The inline reconciliation panel must keep the digital count full-width and below all nine cash denominations: " + JSON.stringify(alignedLayout));
    }
    const mixedBeforeReconciliation = await captureWalletAccountingSnapshot(page);
    if (!mixedBeforeReconciliation.ledgerSummaryConsistent) throw new Error("Mixed account summaries do not match ledger-derived balances before reconciliation.");
    await page.locator("#reconcileDenominations [data-count-denom]").evaluateAll(inputs => {
      inputs.forEach(input => { input.value = "0"; });
      inputs.forEach(input => input.dispatchEvent(new Event("input", { bubbles: true })));
    });
    await page.locator('#reconcileDenominations [data-count-denom="1"]').fill("1");
    await page.locator("#reconcileDigitalCount").fill("5.50");
    await page.waitForFunction(() => {
      const text = document.querySelector("#reconcileResult")?.textContent || "";
      return text.includes("Recorded") && text.includes("Counted") && text.includes("Adjustment ₱0.00");
    }, null, { timeout: 10000 });
    await page.locator("#reconcileDigitalCount").fill("5.51");
    await page.waitForFunction(() => document.querySelector("#reconcileResult")?.textContent.includes("Adjustment +₱0.01"), null, { timeout: 10000 });
    const mixedAfterReconciliation = await captureWalletAccountingSnapshot(page);
    if (JSON.stringify(mixedAfterReconciliation) !== JSON.stringify(mixedBeforeReconciliation)) {
      throw new Error("Reconciliation preview mutated ledger transactions, partition metadata, derived balances, or wallet aggregate.");
    }

    await page.locator('#reconcileResult [data-reconciliation-action="add"]').click();
    await page.waitForFunction(() => document.querySelector("#reconcileResult")?.textContent.includes("in the transaction draft"), null, { timeout: 10000 });
    const correctionDraft = await page.locator("#movementRows .movement-card[data-reconciliation-account]").evaluate(card => ({
      account: card.querySelector(".account-input")?.value,
      reconciliationAccount: card.dataset.reconciliationAccount,
      digital: Number(card.querySelector(".digital-input")?.value || 0)
    }));
    if (correctionDraft.account !== "Mixed Wallet" || Math.round(correctionDraft.digital * 100) !== 1 ||
        await page.locator("#descriptionInput").inputValue() !== "Balance reconciliation") {
      throw new Error("The reconciliation correction was not added to the ordinary transaction draft.");
    }
    if (!(await page.locator("#reconcileResult").textContent()).includes("in the transaction draft")) {
      throw new Error("The reconciliation panel did not explain that the correction remains an unsaved transaction draft.");
    }
    await page.locator("#transactionForm").evaluate(form => form.requestSubmit());
    await page.waitForFunction(async () => {
      const records = await WalletStorage.getAllTransactions();
      return records.some(record => record.description === "Balance reconciliation" &&
        record.entries.some(entry => entry.account === "Mixed Wallet" && Math.round(Number(entry.digital) * 100) === 1));
    }, null, { timeout: 10000 });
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
        finalState.partitions.find(item => item.displayName === "Digital Wallet")?.isHidden !== true ||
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
    await page.locator("#totalBalance").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    // This is the final reload in the scenario. Install the spy in the final
    // page realm so the following UI lifecycle interactions are measured.
    await page.evaluate(() => {
      const controller = globalThis.WalletPartitionManagementController;
      if (!controller) throw new Error("Partition management controller was not loaded after the final lifecycle reload.");
      const calls = { create: 0, updateType: 0, visibility: 0 };
      const wrap = (method, key) => {
        const original = controller[method];
        if (typeof original !== "function") throw new Error("Missing partition controller method after final lifecycle reload: " + method);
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
    const beforeUiLifecycle = await captureWalletAccountingSnapshot(page);
    await page.locator('.bottom-nav [data-screen="accountsScreen"]').click();
    await page.locator("#managePartitionsButton").click();
    await page.locator("#partitionManagerDialog[open]").waitFor();
    const nonZeroRow = page.locator(".partition-manager-row").filter({ hasText: "Digital Wallet" });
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
    const controllerCalls = await page.evaluate(() => globalThis.__partitionManagementControllerCalls);
    if (!controllerCalls || controllerCalls.create < 1 || controllerCalls.updateType < 1 || controllerCalls.visibility < 2) {
      throw new Error("The app adapter did not delegate create, type, and visibility actions to the typed partition controller: " + JSON.stringify(controllerCalls));
    }
    if (errors.length) throw new Error("Partition management produced browser errors: " + errors.join("; "));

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
