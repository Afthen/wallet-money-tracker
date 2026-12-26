const { firefox, chromium } = require("playwright");
const { startDevServer } = require("../scripts/dev-server");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };

const tapAndFill = async (locator, value) => {
  await locator.click();
  await locator.fill(value);
};
const tapAndSelect = async (locator, value) => {
  await locator.click();
  await locator.selectOption(value);
};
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
  await page.waitForFunction(() => {
    const active = document.querySelector(".screen.active");
    return active && getComputedStyle(active).display !== "none" &&
      getComputedStyle(active).visibility === "visible";
  });
  await page.locator(".screen.active").first().evaluate(async element => {
    const animations = element.getAnimations({ subtree: true }).filter(animation =>
      Number.isFinite(animation.effect?.getComputedTiming().endTime)
    );
    await Promise.all(animations.map(animation => animation.finished.catch(() => {})));
  });
  const activeScreen = await page.evaluate(() => {
    const screens = [...document.querySelectorAll(".screen.active")];
    const visible = screens.find(element => {
      const rect = element.getBoundingClientRect();
      return getComputedStyle(element).visibility === "visible" &&
        rect.width > 0 && rect.height > 0 && rect.right > 0 &&
        rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;
    });
    return visible?.id || screens[0]?.id || "";
  });
  if (activeScreen !== "dashboardScreen") {
    await page.locator(".screen.active").evaluateAll(elements => elements.forEach(element => { element.scrollTop = 0; }));
    await page.waitForFunction(() => [...document.querySelectorAll(".back-to-overview")].some(element => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return style.display !== "none" && style.visibility === "visible" &&
        rect.width > 0 && rect.height > 0 && rect.right > 0 &&
        rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;
    }));
    const back = page.locator(".back-to-overview:visible").first();
    await back.evaluate(element => element.click());
    await page.waitForFunction(() => document.querySelector(".screen.active")?.id === "dashboardScreen");
  }
};
const openHistoryScreen = async page => {
  await openHomeScreen(page);
  await page.locator("#openHistoryButton").click();
  await page.waitForFunction(() => document.body.dataset.activeScreen === "ledgerScreen");
};
const openAddDialog = async page => {
  await openHistoryScreen(page);
  await page.locator("#openAddFromHistoryButton").click();
};
const dispatchTouchSwipe = async (page, edge, distance, identifier) => page.evaluate(({ edge, distance, identifier }) => {
  const drawerTop = document.querySelector("#ledgerScreen").getBoundingClientRect().top;
  const startY = edge === "top" ? drawerTop + 16 : window.innerHeight - 2;
  const endY = edge === "top" ? startY + distance : startY - distance;
  const start = { identifier, clientX: 180, clientY: startY };
  const end = { identifier, clientX: 180, clientY: endY };
  const dispatch = (type, touches, changedTouches) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(event, { touches: { value: touches }, changedTouches: { value: changedTouches } });
    const target = document.elementFromPoint(180, startY) || document;
    target.dispatchEvent(event);
    return event;
  };
  dispatch("touchstart", [start], [start]);
  const move = dispatch("touchmove", [end], [end]);
  dispatch("touchend", [], [end]);
  return move.defaultPrevented;
}, { edge, distance, identifier });
const openPartitionsScreen = async page => {
  await openHomeScreen(page);
  await page.locator("#openAllPartitionsButton").click();
};

const choosePartition = async (card, name) => {
  const select = card.locator(".account-input");
  const options = await select.locator("option").evaluateAll(items => items.map(option => option.value));
  if (options.includes(name)) {
    await tapAndSelect(select, name);
    if (await select.inputValue() === name) return;
    throw new Error("Existing partition could not be selected: " + name + " (selected: " + await select.inputValue() + ")");
  }
  await card.locator(".new-partition-button").click();
  await tapAndFill(card.locator(".new-partition-input"), name);
  await card.locator(".confirm-new-partition").click();
  if (await select.inputValue() !== name) throw new Error("New partition was not selected: " + name);
};

function installUxInstrumentation() {
  window.__fullLedgerReads = 0;
  try {
    window.__uxResults = JSON.parse(sessionStorage.getItem("wallet-ux-results") || "[]");
    if (!Array.isArray(window.__uxResults)) window.__uxResults = [];
  } catch {
    window.__uxResults = [];
  }
  window.__uxActiveTask = null;
  const recordScreen = () => {
    const active = window.__uxActiveTask;
    const screen = document.querySelector(".screen.active")?.id;
    if (!active || !screen || screen === active.lastScreen) return;
    if (active.lastScreen) active.screenTransitions += 1;
    active.lastScreen = screen;
    active.screens.add(screen);
  };
  document.addEventListener("click", () => {
    if (window.__uxActiveTask) window.__uxActiveTask.taps += 1;
  }, true);
  window.addEventListener("error", () => {
    if (window.__uxActiveTask) window.__uxActiveTask.errors += 1;
  });
  window.addEventListener("unhandledrejection", () => {
    if (window.__uxActiveTask) window.__uxActiveTask.errors += 1;
  });
  const nativeConfirm = window.confirm.bind(window);
  window.confirm = message => {
    if (window.__uxActiveTask) {
      window.__uxActiveTask.confirmations += 1;
      window.__uxActiveTask.taps += 1;
    }
    return nativeConfirm(message);
  };
  new MutationObserver(recordScreen).observe(document.documentElement, {
    subtree: true, attributes: true, attributeFilter: ["class"]
  });
  window.__uxBeginTask = name => {
    window.__uxActiveTask = {
      name, startedAt: performance.now(), taps: 0, screenTransitions: 0,
      screens: new Set(), lastScreen: null, confirmations: 0, errors: 0
    };
    recordScreen();
  };
  window.__uxEndTask = () => {
    recordScreen();
    const active = window.__uxActiveTask;
    if (!active) throw new Error("No active UX task to finish.");
    const result = {
      name: active.name, completed: true, taps: active.taps,
      screenTransitions: active.screenTransitions, screens: [...active.screens],
      confirmations: active.confirmations, errors: active.errors,
      elapsedMs: Math.round(performance.now() - active.startedAt)
    };
    window.__uxResults.push(result);
    try { sessionStorage.setItem("wallet-ux-results", JSON.stringify(window.__uxResults)); } catch {}
    window.__uxActiveTask = null;
    return result;
  };
  const originalGetAll = IDBObjectStore.prototype.getAll;
  IDBObjectStore.prototype.getAll = function (...args) {
    if (this.name === "transactions" && args[1] === undefined && (args.length === 0 || args[0] == null)) window.__fullLedgerReads++;
    return originalGetAll.apply(this, args);
  };
}

async function verifyPartitionIdentityMigration(browser, baseUrl) {
  const seedLegacyDatabase = async (page, records, summaries) => {
    await page.route("**/js/app.js", route => route.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
    await page.goto(baseUrl);
    await page.evaluate(async ({ records, summaries }) => {
      const request = indexedDB.open("wallet-money-tracker", 2);
      const db = await new Promise((resolve, reject) => {
        request.onupgradeneeded = () => {
          const database = request.result;
          const transactions = database.createObjectStore("transactions", { keyPath: "id" });
          transactions.createIndex("byDate", "dateKey");
          transactions.createIndex("byAccountDate", "accountDateKeys", { multiEntry: true });
          transactions.createIndex("byRecent", "sortKey");
          database.createObjectStore("metadata", { keyPath: "key" });
          database.createObjectStore("accountSummaries", { keyPath: "account" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = db.transaction(["transactions", "metadata", "accountSummaries"], "readwrite");
      const transactions = tx.objectStore("transactions");
      const metadata = tx.objectStore("metadata");
      const accountSummaries = tx.objectStore("accountSummaries");
      const accountKeyPart = value => Array.from(value).map(character => character.charCodeAt(0).toString(16).padStart(4, "0")).join("");
      for (const record of records) {
        const accounts = [...new Set(record.entries.map(entry => entry.account))];
        transactions.put({
          ...record,
          dateKey: record.date,
          accountDateKeys: accounts.map(account => accountKeyPart(account) + "|" + record.date),
          sortKey: "1|" + record.createdAt
        });
      }
      for (const summary of summaries) accountSummaries.put(summary);
      metadata.put({ key: "transactionCount", value: records.length });
      metadata.put({ key: "accountSummaryVersion", value: 1 });
      metadata.put({ key: "hasHistoricalData", value: false });
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error || new Error("Legacy seed transaction aborted."));
        tx.onerror = () => reject(tx.error || new Error("Legacy seed transaction failed."));
      });
      db.close();
    }, { records, summaries });
    await page.unroute("**/js/app.js");
  };

  const validRecords = [
    {
      id: "legacy-wallet-1", date: "2026-01-01", description: "First synthetic entry",
      entries: [
        { account: "Wallet", counts: Array(9).fill(0), digital: 10, amount: 10 },
        { account: "Cafe\u0301", counts: [0, 0, 0, 0, 1, 0, 0, 0, 0], digital: 0, amount: 50 }
      ],
      imported: false, createdAt: "2026-01-01T00:00:00.000Z"
    },
    {
      id: "legacy-wallet-2", date: "2026-01-02", description: "Second synthetic entry",
      entries: [
        { account: " wallet  ", counts: Array(9).fill(0), digital: 5, amount: 5 },
        { account: "Café", counts: Array(9).fill(0), digital: 3, amount: 3 }
      ],
      imported: false, createdAt: "2026-01-02T00:00:00.000Z"
    }
  ];
  const validSummaries = [
    { account: "Wallet", counts: Array(9).fill(0), digitalCents: 1000, transactionCount: 1 },
    { account: " wallet  ", counts: Array(9).fill(0), digitalCents: 500, transactionCount: 1 },
    { account: "Cafe\u0301", counts: [0, 0, 0, 0, 1, 0, 0, 0, 0], digitalCents: 0, transactionCount: 1 },
    { account: "Café", counts: Array(9).fill(0), digitalCents: 300, transactionCount: 1 }
  ];

  const validContext = await browser.newContext({ serviceWorkers: "block" });
  const validPage = await validContext.newPage();
  try {
    await seedLegacyDatabase(validPage, validRecords, validSummaries);
    await validPage.reload();
    await validPage.waitForFunction(() => document.querySelector("#accountGrid")?.textContent.includes("Wallet"), null, { timeout: 10000 });
    const migrated = await validPage.evaluate(async () => {
      const request = indexedDB.open("wallet-money-tracker");
      const db = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = db.transaction(["transactions", "metadata", "accountSummaries", "partitions"], "readonly");
      const readAll = store => new Promise((resolve, reject) => {
        const request = tx.objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const [records, metadata, summaries, partitions] = await Promise.all([
        readAll("transactions"), readAll("metadata"), readAll("accountSummaries"), readAll("partitions")
      ]);
      const result = { version: db.version, goalIndexExists: tx.objectStore("transactions").indexNames.contains("byGoal"), records, metadata: Object.fromEntries(metadata.map(item => [item.key, item.value])), summaries, partitions };
      db.close();
      return result;
    });
    if (migrated.version !== 6 || migrated.goalIndexExists || migrated.records.length !== 2) throw new Error("The v2 wallet was not upgraded to schema v6 without retaining a goal-specific transaction index or losing transactions.");
    const entries = migrated.records.flatMap(record => record.entries);
    if (entries.some(entry => !entry.displayName || !entry.account)) throw new Error("Migration did not preserve display labels and canonical identities.");
    if (entries[0].account !== "wallet" || entries[0].displayName !== "Wallet" ||
        entries[1].account !== "café" || entries[1].displayName !== "Cafe\u0301" ||
        entries[2].account !== "wallet" || entries[2].displayName !== "wallet" ||
        entries[3].account !== "café" || entries[3].displayName !== "Café") {
      throw new Error("Migration did not canonicalize equivalent names while preserving each original label.");
    }
    if (migrated.records.map(record => record.id).join(",") !== "legacy-wallet-1,legacy-wallet-2" ||
        entries.map(entry => entry.amount).join(",") !== "10,50,5,3" ||
        entries.map(entry => entry.digital).join(",") !== "10,0,5,3" ||
        entries[1].counts[4] !== 1) {
      throw new Error("The identity migration changed ledger amounts, denominations, or transaction identity.");
    }
    const byAccount = Object.fromEntries(migrated.summaries.map(summary => [summary.account, summary]));
    if (Object.keys(byAccount).sort().join(",") !== "café,wallet") throw new Error("Equivalent v2 labels were not merged into two canonical summaries.");
    if (byAccount.wallet.displayName !== "Wallet" || byAccount.wallet.digitalCents !== 1500 || byAccount.wallet.transactionCount !== 2) {
      throw new Error("Wallet summary did not reconcile after the identity migration.");
    }
    if (byAccount.café.displayName !== "Cafe\u0301" || byAccount.café.counts[4] !== 1 ||
        byAccount.café.digitalCents !== 300 || byAccount.café.transactionCount !== 2) {
      throw new Error("Unicode partition summary did not reconcile after the identity migration.");
    }
    if (migrated.metadata.transactionCount !== 2 || migrated.metadata.accountSummaryVersion !== 2) {
      throw new Error("Migration metadata did not reconcile with the ledger.");
    }
    const migratedPartitions = Object.fromEntries(migrated.partitions.map(partition => [partition.account, partition]));
    if (Object.keys(migratedPartitions).sort().join(",") !== "café,wallet") {
      throw new Error("The v4 registry must derive every partition from canonical ledger movements.");
    }
    if (migratedPartitions.wallet.type !== "digital" || migratedPartitions.café.type !== "mixed" ||
        Object.values(migratedPartitions).some(partition => partition.isHidden !== false)) {
      throw new Error("The v4 registry did not classify historical media or default existing partitions to visible.");
    }
    const registryApi = await validPage.evaluate(async () => {
      const before = await WalletStorage.getAllTransactions();
      const partitions = await WalletStorage.getPartitions();
      const walletRejected = await WalletStorage.updatePartition("wallet", { type: "physical" }).then(() => false, error => error.name === "AbortError" || error.message === "Partition update was interrupted.");
      const cafeRejected = await WalletStorage.updatePartition("café", { type: "digital" }).then(() => false, error => error.name === "AbortError" || error.message === "Partition update was interrupted.");
      const empty = await WalletStorage.createPartition("Empty fixture");
      const typed = await WalletStorage.updatePartition(empty.account, { type: "digital", isHidden: true });
      const shown = await WalletStorage.updatePartition(empty.account, { isHidden: false });
      const after = await WalletStorage.getAllTransactions();
      return {
        partitions,
        walletRejected,
        cafeRejected,
        empty: { type: empty.type, isHidden: empty.isHidden },
        typed: { type: typed.type, isHidden: typed.isHidden },
        shown: { type: shown.type, isHidden: shown.isHidden },
        beforeIds: before.map(item => item.id).sort(),
        afterIds: after.map(item => item.id).sort()
      };
    });
    if (!registryApi.walletRejected || !registryApi.cafeRejected ||
        registryApi.empty.type !== "physical" || registryApi.empty.isHidden !== false ||
        registryApi.typed.type !== "digital" || registryApi.typed.isHidden !== true ||
        registryApi.shown.type !== "digital" || registryApi.shown.isHidden !== false ||
        registryApi.beforeIds.join(",") !== registryApi.afterIds.join(",")) {
      throw new Error("Partition create/update rules changed ledger records or failed to preserve registry metadata.");
    }
    for (const record of migrated.records) {
      const expected = [...new Set(record.entries.map(entry => entry.account))];
      const encoded = expected.map(account => Array.from(account).map(character => character.charCodeAt(0).toString(16).padStart(4, "0")).join("") + "|" + record.date);
      if (record.accountDateKeys.length !== encoded.length || encoded.some(key => !record.accountDateKeys.includes(key))) {
        throw new Error("The account/date index keys were not rebuilt from canonical identities.");
      }
    }
  } finally {
    await validContext.close();
  }

  const invalidContext = await browser.newContext({ serviceWorkers: "block" });
  const invalidPage = await invalidContext.newPage();
  try {
    await seedLegacyDatabase(invalidPage, [{
      id: "legacy-invalid", date: "2026-01-03", description: "Invalid synthetic entry",
      entries: [{ account: "", counts: Array(9).fill(0), digital: 0, amount: 0 }],
      imported: false, createdAt: "2026-01-03T00:00:00.000Z"
    }], []);
    await invalidPage.reload();
    await invalidPage.waitForFunction(() => document.body.textContent.includes("Unable to load your tracker"), null, { timeout: 10000 });
    const rollback = await invalidPage.evaluate(async () => {
      const request = indexedDB.open("wallet-money-tracker");
      const db = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const tx = db.transaction(["transactions", "metadata", "accountSummaries"], "readonly");
      const read = store => new Promise((resolve, reject) => {
        const request = tx.objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const [records, metadata, summaries] = await Promise.all([read("transactions"), read("metadata"), read("accountSummaries")]);
      const version = db.version;
      db.close();
      return { version, records, metadata: Object.fromEntries(metadata.map(item => [item.key, item.value])), summaries };
    });
    if (rollback.version !== 2 || rollback.records.length !== 1 || rollback.records[0].entries[0].account !== "" || rollback.records[0].entries[0].displayName || rollback.metadata.accountSummaryVersion !== 1 || rollback.metadata.transactionCount !== 1 || rollback.summaries.length !== 0) {
      throw new Error("A failed v3 migration did not roll back atomically to the original v2 record.");
    }
  } finally {
    await invalidContext.close();
  }
}

async function main(browserType) {
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const target = path.resolve(root, "." + (pathname === "/" ? "/index.html" : pathname));
    if (!target.startsWith(root + path.sep) && target !== path.join(root, "index.html")) {
      response.writeHead(403).end("Forbidden"); return;
    }
    fs.readFile(target, (error, content) => {
      if (error) { response.writeHead(404).end("Not found"); return; }
      response.writeHead(200, { "Content-Type": types[path.extname(target)] || "application/octet-stream" }).end(content);
    });
  });
  await new Promise(resolve => server.listen(4173, "127.0.0.1", resolve));
  let browser;
  let context;
  let page;
  let devServer;
  let devContext;
  const failures = [];
  const auxiliaryUxMetrics = [];
  const assertTouchTarget = async (locator, label) => {
    const bounds = await locator.boundingBox();
    // Browser layout can report a nominal 44 CSS-pixel target a few thousandths below 44.
    if (!bounds || bounds.width < 43.99 || bounds.height < 43.99) {
      throw new Error(label + " is smaller than the 44px touch-target baseline (0.01px layout tolerance): " + JSON.stringify(bounds));
    }
  };
  const beginUxTask = name => page.evaluate(task => window.__uxBeginTask(task), name);
  const endUxTask = () => page.evaluate(() => window.__uxEndTask());
  try {
    browser = await browserType.launch({ headless: true });
    await verifyPartitionIdentityMigration(browser, "http://127.0.0.1:4173");
    const contextOptions = { serviceWorkers: "block", acceptDownloads: true };
    if (browserType === chromium) Object.assign(contextOptions, { isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    context = await browser.newContext(contextOptions);
    page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    page.on("pageerror", error => failures.push(error.message));
    devServer = await startDevServer({ root, host: "localhost", port: 0 });
    devContext = await browser.newContext({ serviceWorkers: "allow" });
    const devPage = await devContext.newPage();
    await devPage.goto(devServer.url);
    await devPage.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    const devServiceWorkerRegistered = await devPage.evaluate(async () =>
      "serviceWorker" in navigator && Boolean(await navigator.serviceWorker.getRegistration())
    );
    if (devServiceWorkerRegistered) throw new Error("Local development must not register the production service worker.");
    await devContext.close();
    devContext = null;
    await devServer.close();
    devServer = null;

    await page.goto("http://127.0.0.1:4173");
    await page.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    const movementColumnStyle = await page.locator("#movementRows").evaluate(element => ({
      display: getComputedStyle(element).display,
      overflowX: getComputedStyle(element).overflowX,
      cardFlexBasis: getComputedStyle(element.querySelector(".movement-card")).flexBasis
    }));
    if (movementColumnStyle.display !== "flex" ||
        !["auto", "scroll"].includes(movementColumnStyle.overflowX) ||
        movementColumnStyle.cardFlexBasis === "auto") {
      throw new Error("Transaction partition movements must render as horizontally scrollable columns.");
    }
    await page.evaluate(installUxInstrumentation);
    if (await page.locator(".topbar").count() !== 0) throw new Error("The persistent app-title header must not consume Home screen space.");
    await page.emulateMedia({ colorScheme: "light" });
    if (await page.locator("#dashboardScreen .hero-card").count() !== 0) throw new Error("Home must not present an aggregate tracked-balance card.");
    const homeCopy = await page.locator("#dashboardScreen").innerText();
    if (/Total tracked balance|Current balances by partition/i.test(homeCopy)) throw new Error("Home must not imply one aggregate spendable balance or repeat partition headings.");
    const addFab = page.locator("#openAddButton");
    if (await addFab.count() !== 1 || !(await addFab.isVisible())) throw new Error("Home must expose one visible floating Add transaction action.");
    if ((await addFab.getAttribute("aria-label")) !== "Add transaction") throw new Error("The floating action must have an accessible name.");
    const fabGeometry = await addFab.evaluate(element => ({ width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height }));
    if (fabGeometry.width < 48 || fabGeometry.height < 48) throw new Error("The floating action must retain a comfortable touch target.");
    await addFab.click();
    await page.waitForFunction(() => document.body.dataset.activeScreen === "addScreen" && document.getElementById("addDialog")?.open);
    await page.locator("#closeAddButton").click();
    await page.waitForFunction(() => document.body.dataset.activeScreen === "dashboardScreen");
    if (!(await addFab.isVisible())) throw new Error("The floating action must return when Home is active.");
    await addFab.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.body.dataset.activeScreen === "addScreen" && document.getElementById("addDialog")?.open);
    await page.locator("#closeAddButton").click();
    await page.waitForFunction(() => document.body.dataset.activeScreen === "dashboardScreen");
    if (!(await addFab.isVisible())) throw new Error("Keyboard activation must return to Home with the floating action restored.");
    await openHistoryScreen(page);
    const addAction = page.locator("#openAddFromHistoryButton");
    const addGeometry = await addAction.evaluate(element => ({ width: element.getBoundingClientRect().width, height: element.getBoundingClientRect().height, background: getComputedStyle(element).backgroundColor, border: getComputedStyle(element).borderWidth }));
    if (addGeometry.width < 44 || addGeometry.height < 44 || addGeometry.background !== "rgba(0, 0, 0, 0)" || addGeometry.border !== "0px") throw new Error("The Transactions Add action must be a compact unboxed control with an accessible hit target.");
    const homeEmptyStyle = await page.locator("#dashboardScreen .empty-state").first().evaluate(element => ({ background: getComputedStyle(element).backgroundColor, radius: getComputedStyle(element).borderRadius, border: getComputedStyle(element).borderTopWidth }));
    if (homeEmptyStyle.background === "rgba(0, 0, 0, 0)" || homeEmptyStyle.radius === "0px" || homeEmptyStyle.border === "0px") throw new Error("Home empty state must retain its original surfaced card hierarchy.");
    await page.locator("#ledgerScreen.active").waitFor({ state: "visible" });
    if (await page.locator("#openAddButton").isVisible()) throw new Error("The floating Add action must be hidden while Transactions is active.");
    await openHomeScreen(page);
    await page.locator("#searchInput").fill("");
    await openHistoryScreen(page);
    if (!(await page.locator("#ledgerScreen").evaluate(element => element.classList.contains("active")))) throw new Error("Home must provide an entry point to full history.");
    if (!(await page.locator(".back-to-overview:visible").count())) throw new Error("Transactions must provide contextual navigation back to Overview.");
    const beforeHistoryBack=await page.evaluate(()=>performance.timeOrigin);
    await openHomeScreen(page);
    if(await page.evaluate(()=>performance.timeOrigin)!==beforeHistoryBack)throw new Error("Returning to Overview must use in-app navigation, not a document reload.");
    await openPartitionsScreen(page);
    if (!(await page.locator("#accountsScreen").evaluate(element => element.classList.contains("active")))) throw new Error("Home must provide an entry point to all partitions.");
    if (!(await page.locator(".back-to-overview:visible").count())) throw new Error("All partitions must provide contextual navigation back to Overview.");
    await openHomeScreen(page);
    await page.emulateMedia({ colorScheme: "dark" });
    const darkTheme = await page.evaluate(() => ({ body: getComputedStyle(document.body).backgroundColor, homeHeroCount: document.querySelectorAll("#dashboardScreen .hero-card").length }));
    if (darkTheme.body !== "rgb(0, 0, 0)" || darkTheme.homeHeroCount !== 0) throw new Error("Dark mode must keep the neutral black canvas without restoring an aggregate balance card.");
    await page.emulateMedia({ colorScheme: "light" });
    await openHistoryScreen(page);
    await page.locator("#openAddFromHistoryButton").waitFor({ state: "visible", timeout: 10000 });
    await openHomeScreen(page);
    if (await page.locator("#legacyImportPanel, #legacyImportFile, #legacyImportButton").count()) throw new Error("A fresh wallet must not require or prompt for spreadsheet import.");
    const dashboardOnboardingText = await page.locator("#dashboardScreen").innerText();
    if (/\b(spreadsheet|csv|excel|xlsx|tsv)\b/i.test(dashboardOnboardingText)) throw new Error("The empty dashboard must not present spreadsheet-import instructions.");
    const fileInputs = page.locator("input[type=file]");
    if (await fileInputs.count() !== 0 || await page.locator("#historyMigrationScreen").count() !== 0) {
      throw new Error("The completed one-time migration capability must be absent from the wallet.");
    }
    const retiredMigrationRoute = await context.newPage();
    await retiredMigrationRoute.goto("http://127.0.0.1:4173/?one-time-history-migration=1");
    await retiredMigrationRoute.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    if (await retiredMigrationRoute.locator("#historyMigrationScreen").count() !== 0) {
      throw new Error("The retired migration URL must not expose an import surface.");
    }
    await retiredMigrationRoute.close();
    if (!(await page.locator("#accountGrid").innerText()).includes("Add your first transaction")) throw new Error("The empty wallet must explain how to begin tracking.");
    const firstEntryCta = page.locator("#accountGrid .empty-state-action");
    if (await firstEntryCta.innerText() !== "Add first transaction") throw new Error("The empty wallet must expose a direct first-transaction action.");
    await assertTouchTarget(firstEntryCta, "Add first transaction");
    await firstEntryCta.click();
    if (!(await page.locator("#addScreen").evaluate(element => element.classList.contains("active")))) throw new Error("The empty-state action did not open transaction entry.");
    if (!(await page.locator("#addDialog").evaluate(element => element.open))) throw new Error("Transaction entry must open as a modal overlay.");
    if (await page.locator("#dashboardScreen").evaluate(element => getComputedStyle(element).display) === "none") throw new Error("Home must remain visible beneath the Add overlay.");
    if (!(await page.locator("#transactionForm").isVisible())) throw new Error("The first-transaction form is not visible after using the empty-state action.");
    const addScreenOnboardingText = await page.locator("#addScreen").innerText();
    if (/\b(spreadsheet|csv|excel|xlsx|tsv)\b/i.test(addScreenOnboardingText)) throw new Error("The Add screen must not present spreadsheet-import instructions.");
    await page.goBack();
    if (await page.locator("#addDialog").evaluate(element => element.open)) throw new Error("Browser Back must close the Add overlay.");
    await page.waitForTimeout(250);
    const backState = await page.evaluate(() => ({ active: document.body.dataset.activeScreen, hash: location.hash, history: history.state, screens: [...document.querySelectorAll(".screen")].map(element => ({ id: element.id, active: element.classList.contains("active"), display: getComputedStyle(element).display, inert: element.inert })) }));
    if (backState.active !== "dashboardScreen" || backState.screens.find(screen => screen.id === "dashboardScreen")?.display === "none") throw new Error("Browser Back must return to Home: " + JSON.stringify(backState));

    await openAddDialog(page);
    const addDrawerGeometry = await page.locator("#addDialog").evaluate(dialog => {
      const bounds = dialog.getBoundingClientRect();
      const style = getComputedStyle(dialog);
      const backdrop = getComputedStyle(dialog, "::backdrop");
      return {
        top: Math.round(bounds.top), left: Math.round(bounds.left),
        right: Math.round(bounds.right), bottom: Math.round(bounds.bottom),
        width: Math.round(bounds.width), height: Math.round(bounds.height),
        position: style.position, radius: style.borderRadius,
        backdropFilter: backdrop.backdropFilter, backdropBackground: backdrop.backgroundColor
      };
    });
    if (addDrawerGeometry.position !== "fixed" || addDrawerGeometry.top !== 0 ||
        addDrawerGeometry.left !== 0 || addDrawerGeometry.right !== 390 ||
        addDrawerGeometry.bottom !== 844 || addDrawerGeometry.height !== 844 ||
        addDrawerGeometry.radius !== "0px" || addDrawerGeometry.backdropFilter !== "none" ||
        addDrawerGeometry.backdropBackground !== "rgba(0, 0, 0, 0)") {
      throw new Error("Add transaction must be an opaque full-viewport drawer with no blurred or dimmed Home backdrop: " + JSON.stringify(addDrawerGeometry));
    }
    const primaryMovement = page.locator("#movementRows .movement-card").first();
    if (await primaryMovement.locator(".account-input").inputValue() !== "") throw new Error("A new movement must start with no partition selected.");
    if (!(await primaryMovement.locator(".new-partition-button").isVisible())) throw new Error("New partition must be a separate explicit action.");
    if (await primaryMovement.locator(".partition-type-field").count() !== 0) throw new Error("Partition type controls must not exist in transaction entry.");
    await tapAndFill(page.locator("#descriptionInput"), "Unassigned partition guard");
    await tapAndFill(primaryMovement.locator(".digital-input"), "10");
    await page.locator('#transactionForm button[type="submit"]').click();
    await page.waitForFunction(() => document.querySelector("#formError")?.textContent.includes("Select an existing partition"));
    await tapAndFill(primaryMovement.locator(".digital-input"), "0");
    await page.locator("#formError").evaluate(element => { element.textContent = ""; });
    if (await page.locator("#totalBalance").innerText() !== "₱0.00") throw new Error("A movement without a partition selection mutated the ledger.");
    if (await primaryMovement.locator(".movement-mode").count()) throw new Error("Payment-mode selection must not be part of movement composition.");
    if (!(await primaryMovement.locator(".digital-input").isVisible()) ||
        !(await primaryMovement.locator('[data-denom="1000"]').isVisible())) throw new Error("Cash and digital coordinates must be visible together.");
    const denominationOrder = await primaryMovement.locator("[data-denom]").evaluateAll(inputs => inputs.map(input => Number(input.dataset.denom)));
    if (denominationOrder.join(",") !== "1,5,10,20,50,100,200,500,1000") throw new Error("Physical denominations must be displayed vertically in ascending order.");
    await tapAndFill(primaryMovement.locator(".digital-input"), "100");
    await tapAndFill(primaryMovement.locator('[data-denom="1000"]'), "1");
    await assertTouchTarget(primaryMovement.locator(".remove-movement"), "Remove partition");
    const removeAlignment = await primaryMovement.evaluate(card => { const select = card.querySelector(".account-input").getBoundingClientRect(); const remove = card.querySelector(".remove-movement").getBoundingClientRect(); return Math.abs((select.top + select.height / 2) - (remove.top + remove.height / 2)); });
    if (removeAlignment > 1) throw new Error("Remove movement control must align vertically with the partition selector.");
    await assertTouchTarget(primaryMovement.locator('[data-denom-step="1"]').last(), "Increase cash count");
    const stepperStyles = await primaryMovement.locator(".denom-stepper").first().evaluate(element => {
      const minus = getComputedStyle(element.querySelector('[data-denom-step="-1"]'));
      const plus = getComputedStyle(element.querySelector('[data-denom-step="1"]'));
      return {minusColor:minus.color,plusColor:plus.color,minusBackground:minus.backgroundColor,plusBackground:plus.backgroundColor,minusBorder:minus.borderWidth,plusBorder:plus.borderWidth};
    });
    if (stepperStyles.minusColor !== "rgb(195, 76, 84)" || stepperStyles.plusColor !== "rgb(20, 122, 84)" ||
        stepperStyles.minusBackground !== "rgba(0, 0, 0, 0)" || stepperStyles.plusBackground !== "rgba(0, 0, 0, 0)" ||
        stepperStyles.minusBorder !== "0px" || stepperStyles.plusBorder !== "0px") {
      throw new Error("Denomination controls must be bare red/green icons without button surfaces: " + JSON.stringify(stepperStyles));
    }
    if (!(await primaryMovement.locator(".movement-value").innerText()).includes("1,100.00")) throw new Error("Unified composition did not combine digital and cash amounts.");
    const thousandCountWidth = await primaryMovement.locator('[data-denom="1000"]').evaluate(input => input.getBoundingClientRect().width);
    if (thousandCountWidth < 96) throw new Error("The ₱1,000 denomination count field is too narrow to read and edit comfortably.");
    await primaryMovement.locator('[data-denom-step="-1"]').last().click();
    if (!(await primaryMovement.locator(".movement-value").innerText()).includes("100.00")) throw new Error("Cash decrement did not update the movement total.");
    await primaryMovement.locator('[data-denom-step="1"]').last().click();
    await page.locator("#addMovementButton").click();
    const cashMovement = page.locator("#movementRows .movement-card").nth(1);
    const movementCards = page.locator("#movementRows .movement-card");
    if (await movementCards.count() !== 2) throw new Error("Adding a partition must append a second movement card.");
    if (!(await primaryMovement.isVisible()) || !(await cashMovement.isVisible())) throw new Error("All partition movement cards must remain visible together.");
    await choosePartition(cashMovement, "Savings");
    await tapAndFill(cashMovement.locator('[data-denom="1000"]'), "1");
    if (!(await cashMovement.locator(".movement-value").innerText()).includes("1,000.00")) throw new Error("Cash-only composition did not calculate from denomination counts.");
    if (await cashMovement.locator(".digital-input").inputValue() !== "0") throw new Error("Cash-only composition should retain a zero digital coordinate.");
    if (await primaryMovement.locator(".digital-input").inputValue() !== "100") throw new Error("Adding another partition changed the first partition's digital value.");
    if (await cashMovement.locator('[data-denom="1000"]').inputValue() !== "1") throw new Error("The second partition's cash composition was not retained.");
    await cashMovement.locator(".remove-movement").click();
    if (await page.locator("#movementRows .movement-card").count() !== 1) throw new Error("Removing a partition did not remove its visible movement card.");
    await tapAndFill(primaryMovement.locator(".digital-input"), "0");
    await tapAndFill(primaryMovement.locator('[data-denom="1000"]'), "0");
    await page.setViewportSize({ width: 360, height: 800 });
    const entryOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    if (entryOverflow) throw new Error("Composition-first movement form overflows a 360px phone viewport.");
    await page.setViewportSize({ width: 390, height: 844 });
    await openPartitionsScreen(page);
    await page.locator("#managePartitionsButton").click();
    await page.locator("#newPartitionName").fill("Everyday wallet");
    await page.locator("#newPartitionType").selectOption("mixed");
    await page.locator("#createPartitionButton").click();
    await page.waitForFunction(() => [...document.querySelectorAll(".partition-manager-row")].some(row => row.textContent.includes("Everyday wallet")), null, { timeout: 10000 });
    await page.locator("#closePartitionManager").click();
    const everydayWalletType = await page.evaluate(async () => (await WalletStorage.getPartitions()).find(item => item.displayName === "Everyday wallet")?.type);
    if (everydayWalletType !== "mixed") throw new Error("Everyday wallet must be explicitly configured as Mixed in partition management before a mixed movement.");
    await openHomeScreen(page);
    await beginUxTask("create-mixed-cash-digital-transaction");
    await openAddDialog(page);
    await tapAndFill(page.locator("#descriptionInput"), "E2E opening balance");
    await tapAndFill(page.locator("#dateInput"), "2026-01-02");
    if (await page.locator('[data-date-display-for="dateInput"]').innerText() !== "Fri, Jan 2, 2026") throw new Error("Transaction date must display a readable weekday and month name.");
    await choosePartition(primaryMovement, "Everyday wallet");
    const selectedMovements = await page.locator("#movementRows .movement-card").evaluateAll(cards => cards.map(card => ({
      account: card.querySelector(".account-input")?.value || "",
      digital: card.querySelector(".digital-input")?.value || "",
      cash: [...card.querySelectorAll("[data-denom]")].map(input => input.value)
    })));
    if (selectedMovements.length !== 1 || selectedMovements[0].account !== "Everyday wallet") {
      throw new Error("Unexpected movement state before save: " + JSON.stringify(selectedMovements));
    }
    if (await primaryMovement.getAttribute("aria-label") !== "Everyday wallet composition") throw new Error("Each visible movement card must expose its selected partition name to assistive technology.");
    await tapAndFill(primaryMovement.locator(".digital-input"), "100");
    await tapAndFill(primaryMovement.locator('[data-denom="1000"]'), "1");
    await page.locator('#transactionForm button[type="submit"]').click();
    try {
      await page.waitForFunction(() => {
        const error = document.querySelector("#formError")?.textContent?.trim() || "";
        const recent = document.querySelector("#recentTransactions")?.textContent || "";
        return Boolean(error) || recent.includes("E2E opening balance");
      }, null, { timeout: 10000 });
    } catch {
      const diagnostics = await page.evaluate(() => {
        const form = document.querySelector("#transactionForm");
        const movements = [...document.querySelectorAll("#movementRows .movement-card")];
        return {
          formError: document.querySelector("#formError")?.textContent || "",
          formValid: form instanceof HTMLFormElement ? form.checkValidity() : null,
          invalidFields: form instanceof HTMLFormElement
            ? [...form.elements].filter(element => element instanceof HTMLElement && "checkValidity" in element && !element.checkValidity()).map(element => ({
              id: element.id, name: element.getAttribute("name"), type: element.getAttribute("type"),
              value: "value" in element ? element.value : "", message: "validationMessage" in element ? element.validationMessage : ""
            }))
            : [],
          description: document.querySelector("#descriptionInput")?.value || "",
          date: document.querySelector("#dateInput")?.value || "",
          movements: movements.map(card => ({
            account: card.querySelector(".account-input")?.value || "",
            type: card.querySelector(".partition-type-input")?.value || "",
            typeDisabled: card.querySelector(".partition-type-input")?.disabled || false,
            digital: card.querySelector(".digital-input")?.value || "",
            cash: [...card.querySelectorAll("[data-denom]")].map(input => ({ denomination: input.dataset.denom, value: input.value }))
          })),
          activeScreen: document.querySelector(".screen.active")?.id || "",
          recent: document.querySelector("#recentTransactions")?.textContent || ""
        };
      });
      throw new Error("Initial Firefox transaction submission did not reach a saved/error state: " + JSON.stringify(diagnostics));
    }
    const initialFormError = (await page.locator("#formError").textContent())?.trim() || "";
    if (initialFormError) throw new Error("Initial Firefox transaction save failed: " + initialFormError);
    await openHomeScreen(page);
    await page.locator("#recentTransactions").getByText("E2E opening balance").waitFor({ timeout: 5000 });
    const openingBalanceRow = page.locator("#recentTransactions .transaction-item").filter({ hasText: "E2E opening balance" }).first();
    const recentMeta = await openingBalanceRow.locator(".transaction-meta").innerText();
    if (!recentMeta.includes("Friday, January 2, 2026")) throw new Error("Recent activity must show the full weekday and calendar date; received: " + recentMeta);
    if (await page.locator("#recentTransactions .transaction-breakdown:visible").count() !== 0) throw new Error("Movement details must not dominate or crowd the Home recent-activity list.");
    await endUxTask();
    await page.waitForFunction(() => {
      const status = document.querySelector("#storageStatusPill")?.getAttribute("aria-label") || "";
      return status === "On-device storage protected" || status === "On-device storage may be cleared" || status === "On-device storage status not confirmed";
    });
    const storageStatus = await page.evaluate(() => ({
      label: document.querySelector("#storageStatusPill")?.getAttribute("aria-label"),
      explanation: document.querySelector("#storageStatusPill")?.title || ""
    }));
    if (!storageStatus.explanation.includes("site data") ||
        !["On-device storage protected", "On-device storage may be cleared", "On-device storage status not confirmed"].includes(storageStatus.label)) {
      throw new Error("The wallet must expose the actual browser persistence status and its data-loss limitations.");
    }
    const initialStorageState = await page.evaluate(async () => ({
      fullLedgerReads: window.__fullLedgerReads,
      count: await WalletStorage.getTransactionCount(),
      summaries: await WalletStorage.getAccountSummaries()
    }));
    if (initialStorageState.fullLedgerReads !== 0) throw new Error("App startup or dashboard refresh materialized the entire transaction store.");
    if (initialStorageState.count !== 1 || initialStorageState.summaries.length !== 1 ||
        initialStorageState.summaries[0].account !== "everyday wallet" || initialStorageState.summaries[0].displayName !== "Everyday wallet") throw new Error("Indexed account summaries did not track the initial transaction.");
    if (!(await page.locator("#totalBalance").innerText()).includes("1,100.00")) throw new Error("Initial transaction did not update the total balance.");
    if (!(await page.locator("#totalCashBalance").innerText()).includes("1,000.00")) throw new Error("Home aggregate cash balance did not include the physical denomination.");
    if (!(await page.locator("#totalDigitalBalance").innerText()).includes("100.00")) throw new Error("Home aggregate digital balance did not update with the ledger.");
    await page.setViewportSize({ width: 360, height: 800 });
    const homeOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    if (homeOverflow) throw new Error("Home balance composition overflows a 360px phone viewport.");
    await page.setViewportSize({ width: 390, height: 844 });

    await openAddDialog(page);
    const initialSuggestions = await page.locator("#descriptionSuggestions option").evaluateAll(options => options.map(option => option.value));
    if (initialSuggestions[0] !== "E2E opening balance" || new Set(initialSuggestions.map(value => value.toLowerCase())).size !== initialSuggestions.length || initialSuggestions.length > 8) throw new Error("Recent description suggestions were not newest-first, unique, and capped.");
    await tapAndFill(page.locator("#descriptionInput"), "E2E freeform description");
    if (await page.locator("#descriptionInput").inputValue() !== "E2E freeform description") throw new Error("Description suggestions prevented free-form entry.");
    await openHistoryScreen(page);
    await page.locator('[data-history-period="week"]').click();
    const weekRange = await page.evaluate(() => {
      const today = new Date();
      const monday = new Date(today);
      monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
      const sunday = new Date(monday);
      sunday.setDate(monday.getDate() + 6);
      const format = date => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
      return { start: format(monday), end: format(sunday) };
    });
    if (await page.locator("#dateFromFilter").inputValue() !== weekRange.start ||
        await page.locator("#dateToFilter").inputValue() !== weekRange.end) throw new Error("This week navigation did not use Monday-to-Sunday calendar boundaries.");
    await page.locator('[data-history-period="today"]').click();
    const todayRange = await page.locator("#dateFromFilter").inputValue();
    if (todayRange !== await page.locator("#dateToFilter").inputValue()) throw new Error("Today navigation did not select exactly one calendar day.");
    await page.locator('[data-history-period="month"]').click();
    const currentMonth = await page.locator("#historyMonth").inputValue();
    if (!currentMonth) throw new Error("This month navigation did not expose the selected month.");
    await tapAndFill(page.locator("#historyMonth"), "2026-01");
    await page.locator("#historyMonth").dispatchEvent("change");
    if (await page.locator("#dateFromFilter").inputValue() !== "2026-01-01" ||
        await page.locator("#dateToFilter").inputValue() !== "2026-01-31") throw new Error("Direct month selection did not cover the complete selected month.");
    await page.locator("#previousHistoryMonth").click();
    if (await page.locator("#historyMonth").inputValue() !== "2025-12") throw new Error("Previous-month navigation did not cross the year boundary.");
    await page.locator("#nextHistoryMonth").click();
    if (await page.locator("#historyMonth").inputValue() !== "2026-01") throw new Error("Next-month navigation did not restore the selected month.");
    await page.locator('.ledger-day-heading[data-date="2026-01-02"]').waitFor();
    const searchInput = page.locator("#searchInput");
    if (await searchInput.getAttribute("aria-label") !== "Search activity by description or partition") throw new Error("Activity search has no accessible name.");
    await searchInput.focus();
    const searchFocus = await page.locator(".search-box").evaluate(element => {
      const style = getComputedStyle(element);
      return { width: parseFloat(style.outlineWidth), style: style.outlineStyle };
    });
    if (searchFocus.width < 2 || searchFocus.style === "none") throw new Error("Keyboard focus is not visible on the Activity search field.");
    await assertTouchTarget(page.locator(".filter-chip").first(), "Partition filter");
    await assertTouchTarget(page.locator(".transaction-actions button").first(), "Transaction action");
    const transactionActionStyle = await page.locator(".transaction-actions button").first().evaluate(button => ({ background: getComputedStyle(button).backgroundColor, width: button.getBoundingClientRect().width, iconWidth: button.querySelector("svg")?.getBoundingClientRect().width }));
    if (transactionActionStyle.width < 44 || transactionActionStyle.iconWidth > 20 || transactionActionStyle.background !== "rgba(0, 0, 0, 0)") throw new Error("Transaction actions must be compact, icon-only controls with no button surface.");
    await tapAndFill(searchInput, "E2E opening balance");
    await tapAndFill(page.locator("#dateFromFilter"), "2026-01-02");
    await tapAndFill(page.locator("#dateToFilter"), "2026-01-02");
    const readableDate = await page.locator("#dateFromFilter").evaluate(input => document.querySelector(`[data-date-display-for="${input.id}"]`)?.textContent);
    if (readableDate !== "Fri, Jan 2, 2026") throw new Error("Date selectors must display a readable weekday and month name.");
    await page.locator("#dateToFilter").dispatchEvent("change");
    await page.waitForFunction(() => document.querySelectorAll("#ledgerTransactions .transaction-item").length === 1);
    if (await page.locator("#ledgerTransactions .transaction-item").count() !== 1) throw new Error("Inclusive date filtering did not retain a transaction on both range boundaries.");
    await tapAndFill(page.locator("#dateFromFilter"), "2026-01-03");
    await page.locator("#dateFromFilter").dispatchEvent("change");
    await page.waitForFunction(() => document.querySelector("#ledgerSummary")?.textContent === "Invalid date range");
    await page.locator("#ledgerTransactions").getByText("Start date must be on or before end date.").waitFor();
    await tapAndFill(page.locator("#dateToFilter"), "2026-01-03");
    await page.locator("#dateToFilter").dispatchEvent("change");
    await page.waitForFunction(() => document.querySelector("#ledgerSummary")?.textContent === "0 of 0 transactions shown");
    if (await page.locator("#ledgerTransactions .transaction-item").count() !== 0) throw new Error("A valid empty date range returned a transaction.");
    await page.locator("#clearDateFilters").click();
    await page.waitForFunction(() => document.querySelectorAll("#ledgerTransactions .transaction-item").length === 1);
    if (await page.locator("#ledgerTransactions .transaction-item").count() !== 1) throw new Error("Clearing date filters did not restore matching activity.");
    await tapAndFill(page.locator("#dateFromFilter"), "2026-01-02");
    await tapAndFill(page.locator("#dateToFilter"), "2026-01-02");
    await page.locator("#dateToFilter").dispatchEvent("change");
    await page.waitForFunction(() => document.querySelectorAll("#ledgerTransactions .transaction-item").length === 1);
    await beginUxTask("edit-existing-transaction");
    const opening = page.locator("#ledgerTransactions .transaction-item").first();
    await opening.locator(".transaction-breakdown summary").click();
    const breakdownSurface = await opening.locator(".transaction-breakdown").evaluate(element => ({ background: getComputedStyle(element).backgroundColor, border: getComputedStyle(element).borderWidth }));
    if (breakdownSurface.background !== "rgba(0, 0, 0, 0)" || breakdownSurface.border !== "0px") throw new Error("Transaction movement details must not add a nested card surface.");
    if (await opening.locator('[data-movement-mode="mixed"]').count() !== 1) throw new Error("Mixed movement type label is missing from the transaction breakdown.");
    await opening.locator("[data-edit]").click();
    await page.locator("#editDialog[open]").waitFor();
    const editedMovement = page.locator("#editMovementRows .movement-card").first();
    if (await editedMovement.locator(".movement-mode").count()) throw new Error("Edit flow must use the same unified composition editor.");
    if (!(await editedMovement.locator(".digital-input").isVisible()) ||
        !(await editedMovement.locator('[data-denom="1000"]').isVisible())) throw new Error("Edit flow must show cash and digital coordinates together.");
    if (await page.locator("#editMovementRows .movement-card").count() !== 1 || !(await editedMovement.isVisible())) throw new Error("Edit flow must keep every partition movement visible.");
    await page.locator("#addEditMovementButton").click();
    const secondEditedMovement = page.locator("#editMovementRows .movement-card").nth(1);
    if (await page.locator("#editMovementRows .movement-card").count() !== 2 || !(await secondEditedMovement.isVisible())) throw new Error("Edit flow must show all partition cards after adding another movement.");
    await secondEditedMovement.locator(".remove-movement").click();
    await tapAndFill(page.locator("#editDescription"), "E2E edited opening balance");
    await tapAndFill(page.locator("#editMovementRows .digital-input").first(), "125");
    await page.locator('#editForm button[type="submit"]').click();
    await page.getByText("Transaction updated").waitFor();
    await openAddDialog(page);
    const updatedSuggestions = await page.locator("#descriptionSuggestions option").evaluateAll(options => options.map(option => option.value));
    if (updatedSuggestions[0] !== "E2E edited opening balance") throw new Error("Recent description suggestions did not refresh after editing a transaction.");
    await openHistoryScreen(page);
    await tapAndFill(page.locator("#searchInput"), "E2E edited opening balance");
    await page.locator("#ledgerTransactions").getByText("E2E edited opening balance").waitFor();
    if (!(await page.locator("#totalBalance").innerText()).includes("1,125.00")) throw new Error("Editing did not persist the revised amount.");
    await endUxTask();

    await beginUxTask("create-balanced-multi-partition-transaction");
    await page.locator("#openAddFromHistoryButton").click();
    await tapAndFill(page.locator("#descriptionInput"), "E2E savings transfer");
    const sourceMovement = page.locator("#movementRows .movement-card").first();
    await choosePartition(sourceMovement, "Everyday wallet");
    await tapAndFill(sourceMovement.locator(".digital-input"), "-25");
    await page.locator("#addMovementButton").click();
    const destinationMovement = page.locator("#movementRows .movement-card").nth(1);
    await choosePartition(destinationMovement, "E2E Physical Destination");
    await tapAndFill(destinationMovement.locator('[data-denom="20"]'), "1");
    await tapAndFill(destinationMovement.locator('[data-denom="5"]'), "1");
    if (!(await page.locator("#entryNet").innerText()).includes("0.00")) {
      throw new Error("A partition-to-partition transfer must balance in the normal transaction editor.");
    }
    if (await page.evaluate(() => window.__uxActiveTask.confirmations) !== 0) {
      throw new Error("A balanced normal-editor transfer must not trigger a redundant confirmation.");
    }
    if (await page.locator("#movementRows .movement-card").count() !== 2) throw new Error("The normal editor did not compose both partition movements.");
    const movementColumns = await page.locator("#movementRows").evaluate(element => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      cardCount: element.querySelectorAll(".movement-card").length
    }));
    if (movementColumns.cardCount !== 2 || movementColumns.scrollWidth <= movementColumns.clientWidth) {
      throw new Error("Two partition movements must occupy separate horizontally scrollable columns.");
    }
    await page.locator("#movementRows").evaluate(element => { element.scrollLeft = element.scrollWidth; });
    const secondColumnVisible = await page.locator("#movementRows .movement-card").nth(1).evaluate(card => {
      const container = card.parentElement.getBoundingClientRect();
      const column = card.getBoundingClientRect();
      return column.left >= container.left - 1 && column.right <= container.right + 1;
    });
    if (!secondColumnVisible) throw new Error("The second partition column must be reachable by horizontal scrolling.");
    await page.locator("#movementRows").evaluate(element => { element.scrollLeft = 0; });
    const nextColumnPeek = await page.locator("#movementRows").evaluate(element => {
      const container = element.getBoundingClientRect();
      const next = element.querySelectorAll(".movement-card")[1].getBoundingClientRect();
      return next.left < container.right && next.right > container.right;
    });
    if (!nextColumnPeek) throw new Error("The next partition column must visibly peek into the horizontal scroll region as a discoverability cue.");
    await page.locator('#transactionForm button[type="submit"]').click();
    await page.locator("#addDialog").waitFor({ state: "hidden" });
    await openHomeScreen(page);
    await page.locator("#recentTransactions").getByText("E2E savings transfer").waitFor();
    const transferPartitions = await page.evaluate(() => WalletStorage.getPartitions());
    if (transferPartitions.find(item => item.displayName === "E2E Physical Destination")?.type !== "physical") throw new Error("A new partition created from the normal editor must use the explicit Physical default.");
    await endUxTask();

    // Transactions remain a mounted drawer; opening and closing it must preserve its state.
    await openHomeScreen(page);
    await page.locator("#openHistoryButton").click();
    await page.waitForFunction(() => document.body.dataset.activeScreen === "ledgerScreen");
    await page.locator("#ledgerScreen.drawer-open").waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const drawer = document.querySelector("#ledgerScreen");
      return drawer && drawer.getBoundingClientRect().top <= 1;
    });
    if (!(await page.locator("#dashboardScreen").evaluate(element => element.isConnected && getComputedStyle(element).display !== "none"))) {
      throw new Error("Home must remain mounted and rendered behind the Transactions drawer.");
    }
    const drawerState = await page.locator("#ledgerScreen").evaluate(element => {
      const style = getComputedStyle(element);
      const bounds = element.getBoundingClientRect();
      const backdrop = getComputedStyle(document.body, "::before");
      const grab = getComputedStyle(element.querySelector(".transactions-drawer-grab"));
      return {
        visible: style.visibility, position: style.position, transform: style.transform, inert: element.inert,
        ariaHidden: element.getAttribute("aria-hidden"), bottom: Math.round(bounds.bottom),
        top: Math.round(bounds.top), left: Math.round(bounds.left), right: Math.round(bounds.right),
        height: Math.round(bounds.height),
        backdropFilter: backdrop.backdropFilter,
        homeFilter: getComputedStyle(document.getElementById("dashboardScreen")).filter,
        homeInert: document.getElementById("dashboardScreen").inert,
        homeAriaHidden: document.getElementById("dashboardScreen").getAttribute("aria-hidden"),
        grabPosition: grab.position, grabTouchAction: grab.touchAction,
        viewportHeight: window.innerHeight, viewportWidth: window.innerWidth
      };
    });
    if (drawerState.visible !== "visible" || drawerState.position !== "fixed" || drawerState.inert || drawerState.ariaHidden !== "false" ||
        drawerState.top > 1 || drawerState.bottom < drawerState.viewportHeight - 1 ||
        drawerState.left > 1 || drawerState.right < drawerState.viewportWidth - 1 ||
        drawerState.height < drawerState.viewportHeight - 1 || drawerState.backdropFilter !== "none" ||
        drawerState.homeFilter !== "none" || !drawerState.homeInert || drawerState.homeAriaHidden !== "true" || drawerState.grabPosition !== "sticky" ||
        drawerState.grabTouchAction !== "none") {
      throw new Error("Transactions must occupy the full viewport as an opaque drawer with no blurred Home layer: " + JSON.stringify(drawerState));
    }
    await page.locator("#searchInput").fill("E2E savings");
    const drawerScroll = await page.locator("#ledgerScreen").evaluate(element => { element.scrollTop = 180; return element.scrollTop; });
    await dispatchTouchSwipe(page, "top", 180, 92);
    await page.waitForFunction(() => document.body.dataset.activeScreen === "dashboardScreen");
    await page.locator("#openHistoryButton").click();
    await page.waitForFunction(() => document.body.dataset.activeScreen === "ledgerScreen");
    const retainedDrawer = await page.locator("#ledgerScreen").evaluate(element => ({
      scrollTop: element.scrollTop,
      search: element.querySelector("#searchInput").value
    }));
    if (retainedDrawer.search !== "E2E savings" || retainedDrawer.scrollTop < drawerScroll - 2) {
      throw new Error("Closing and reopening Transactions must preserve its query and scroll position: " + JSON.stringify(retainedDrawer));
    }
    await page.locator("#searchInput").fill("");
    await page.waitForFunction(() => document.querySelectorAll("#ledgerTransactions .transaction-item").length === 1);
    await openHomeScreen(page);
    if (await page.locator("#recentTransactions [data-edit], #recentTransactions [data-delete]").count() !== 0) {
      throw new Error("Home recent-activity cards must not expose ledger edit/delete actions.");
    }
    if (await page.locator("#ledgerTransactions [data-edit]").count() !== 1 ||
        await page.locator("#ledgerTransactions [data-delete]").count() !== 1) {
      throw new Error("Ledger rows must retain their explicit edit/delete actions.");
    }
    if (!(await page.locator("#totalBalance").innerText()).includes("1,125.00")) throw new Error("A balanced transfer changed the overall total.");
    try {
      await page.waitForFunction(() =>
        document.querySelector("#totalCashBalance")?.textContent?.includes("1,025.00") &&
        document.querySelector("#totalDigitalBalance")?.textContent?.includes("100.00"), null, { timeout: 5000 });
    } catch {
      const totals = await page.evaluate(async () => ({
        total: document.querySelector("#totalBalance")?.textContent,
        cash: document.querySelector("#totalCashBalance")?.textContent,
        digital: document.querySelector("#totalDigitalBalance")?.textContent,
        partitions: await WalletStorage.getPartitions(),
        latest: (await WalletStorage.getAllTransactions()).slice(-1)[0]
      }));
      throw new Error("Cross-media transfer aggregate mismatch: " + JSON.stringify(totals));
    }

    await openHistoryScreen(page);
    await page.locator("#clearDateFilters").click();
    await page.waitForFunction(() => document.querySelectorAll("#ledgerTransactions .transaction-item").length === 2, null, { timeout: 5000 }).catch(async () => {
      const state = await page.evaluate(() => ({
        active: document.body.dataset.activeScreen,
        search: document.querySelector("#searchInput")?.value,
        summary: document.querySelector("#ledgerSummary")?.textContent,
        rows: document.querySelectorAll("#ledgerTransactions .transaction-item").length,
        filters: [...document.querySelectorAll("#accountFilters button")].map(button => ({ text: button.textContent, selected: button.classList.contains("selected") })),
        dates: [document.querySelector("#dateFromFilter")?.value, document.querySelector("#dateToFilter")?.value]
      }));
      throw new Error("Expected both saved ledger rows after clearing dates: " + JSON.stringify(state));
    });
    await page.locator('#accountFilters [data-account="e2e physical destination"]').click();
    await page.waitForFunction(() => document.querySelectorAll("#ledgerTransactions .transaction-item").length === 1);
    if (await page.locator("#ledgerTransactions .transaction-item").count() !== 1) throw new Error("Destination partition filtering did not retain the transfer row.");
    await page.locator('#accountFilters [data-account="everyday wallet"]').click();
    await page.waitForFunction(() => document.querySelectorAll("#ledgerTransactions .transaction-item").length === 2);
    if (await page.locator("#ledgerTransactions .transaction-item").count() !== 2) throw new Error("Source partition filtering did not retain both matching transactions.");

    await page.reload();
    await page.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    await page.evaluate(installUxInstrumentation);
    await page.locator("#recentTransactions").getByText("E2E savings transfer").waitFor();
    await beginUxTask("inspect-account-balance-and-composition");
    await openPartitionsScreen(page);
    await page.locator("#allAccounts").getByText("Everyday wallet", { exact: true }).waitFor();
    await page.locator("#allAccounts").getByText("E2E Physical Destination", { exact: true }).waitFor();

    await page.locator('#allAccounts [data-open-partition="Everyday wallet"]').click();
    await page.locator("#partitionDetailScreen.active").waitFor();
    if (!(await page.locator("#partitionDetailBalance").innerText()).includes("1,100.00")) throw new Error("Partition detail did not show the ledger-derived post-transfer balance.");
    if (!(await page.locator("#partitionCashBalance").innerText()).includes("1,000.00")) throw new Error("Partition detail did not preserve its physical cash composition.");
    if (!(await page.locator("#partitionDigitalBalance").innerText()).includes("100.00")) throw new Error("Partition detail did not preserve its digital composition.");
    await page.locator("#partitionActivity").getByText("E2E edited opening balance").waitFor();
    await page.locator("#partitionActivity").getByText("E2E savings transfer").waitFor();
    if (await page.locator('#partitionActivity [data-movement-mode="mixed"]').count() !== 1 ||
        await page.locator('#partitionActivity [data-movement-mode="digital"]').count() !== 1) throw new Error("Partition activity did not distinguish mixed opening funds from the digital transfer.");
    await endUxTask();
    await page.setViewportSize({ width: 360, height: 800 });
    const detailOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    if (detailOverflow) throw new Error("Partition detail overflows a 360px phone viewport.");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#partitionSeeAll").click();
    await page.locator("#ledgerScreen.active").waitFor();
    if (!(await page.locator("#accountFilters .selected").innerText()).includes("Everyday wallet")) throw new Error("See-all activity did not retain the selected partition filter.");
    await openPartitionsScreen(page);

    if (!(await page.evaluate(() => typeof WalletReconciliationController?.parseDigitalCents === "function" && typeof WalletReconciliationController?.buildCorrectionMovement === "function" && typeof WalletReconciliationController?.open === "undefined"))) {
      throw new Error("The reconciliation runtime must expose only shared correction arithmetic, not the retired panel workflow.");
    }
    await openAddDialog(page);
    const draftMovement = page.locator("#movementRows .movement-card").first();
    await tapAndSelect(draftMovement.locator(".account-input"), "Everyday wallet");
    const preservedDraftInput = draftMovement.locator(".digital-input");
    await tapAndFill(preservedDraftInput, "12.34");
    await openPartitionsScreen(page);
    await page.locator('#allAccounts [data-open-partition="Everyday wallet"]').click();
    await openAddDialog(page);
    await page.locator("#reconciliationMode").check();
    const reconcileControl = await page.locator("#transactionForm > .reconciliation-mode-toggle").evaluate(element => ({ background: getComputedStyle(element).backgroundColor, border: getComputedStyle(element).borderTopWidth, checkboxWidth: element.querySelector("input").getBoundingClientRect().width, checkboxHeight: element.querySelector("input").getBoundingClientRect().height }));
    if (reconcileControl.background !== "rgba(0, 0, 0, 0)" || reconcileControl.border !== "0px" || reconcileControl.checkboxWidth > 22 || reconcileControl.checkboxHeight > 22) throw new Error("Reconciliation mode must use a compact, unboxed checkbox.");
    await page.locator("#movementRows .account-input").first().selectOption("Everyday wallet");
    if (!(await page.locator("#reconciliationMode").isChecked()) ||
        await page.locator("#movementRows .account-input").first().inputValue() !== "Everyday wallet") {
      throw new Error("Partition reconciliation did not activate the existing transaction form with the selected partition.");
    }
    if (!(await draftMovement.locator(".movement-amount").innerText()).includes("Expected")) {
      throw new Error("The shared movement row did not switch to reconciliation comparison semantics.");
    }
    await page.locator("#reconciliationMode").uncheck();
    if (await preservedDraftInput.inputValue() !== "12.34") {
      throw new Error("Switching reconciliation mode off discarded the existing transaction draft.");
    }
    if (!(await draftMovement.locator(".movement-amount").innerText()).startsWith("Movement total:")) {
      throw new Error("Switching reconciliation mode off did not restore ordinary transaction row semantics.");
    }
    await tapAndFill(preservedDraftInput, "0");
    await openPartitionsScreen(page);
    const reconciliationStartingBalances = await page.evaluate(async () => {
      const summaries = await WalletStorage.getAccountSummaries();
      const first = summaries.find(item => item.account === "everyday wallet");
      const second = summaries.find(item => item.account === "e2e physical destination");
      return {
        first: first ? { counts: first.counts, digitalCents: first.digitalCents } : null,
        second: second ? { counts: second.counts, digitalCents: second.digitalCents } : null
      };
    });
    const secondPartitionExpected = reconciliationStartingBalances.second;
    if (!reconciliationStartingBalances.first || !secondPartitionExpected) {
      throw new Error("Both active partitions must have persisted starting summaries before multi-partition reconciliation.");
    }
    await beginUxTask("reconcile-multiple-partitions");
    await openAddDialog(page);
    await page.locator("#reconciliationMode").check();
    if (!(await page.locator("#reconciliationMode").isChecked())) {
      throw new Error("The reconcile action did not enable transaction reconciliation mode.");
    }
    const reconciliationRow = page.locator("#movementRows .movement-card").first();
    await tapAndSelect(reconciliationRow.locator(".account-input"), "Everyday wallet");
    const reconciliationCounts = await reconciliationRow.locator("[data-denom]").all();
    for (const input of reconciliationCounts) await tapAndFill(input, "0");
    await tapAndFill(reconciliationRow.locator('[data-denom="1000"]'), "2");
    await tapAndFill(reconciliationRow.locator(".digital-input"), "100.00");
    const firstPreview = await reconciliationRow.locator(".movement-amount").innerText();
    if (!firstPreview.includes("Expected ₱1,100.00") ||
        !firstPreview.includes("Counted ₱2,100.00") ||
        !firstPreview.includes("Difference: +₱1,000.00")) {
      throw new Error("The existing transaction row did not preview its expected, counted, and signed difference values: " + firstPreview);
    }
    await page.locator("#addMovementButton").click();
    const secondReconciliationRow = page.locator("#movementRows .movement-card").nth(1);
    await tapAndSelect(secondReconciliationRow.locator(".account-input"), "E2E Physical Destination");
    const secondDenominationInputs = await secondReconciliationRow.locator("[data-denom]").all();
    for (const input of secondDenominationInputs) {
      const denomination = Number(await input.getAttribute("data-denom"));
      const expectedIndex = [1000, 500, 200, 100, 50, 20, 10, 5, 1].indexOf(denomination);
      if (expectedIndex < 0) throw new Error("Unexpected cash denomination in reconciliation form: " + denomination);
      const expectedCount = Number(secondPartitionExpected.counts[expectedIndex] || 0);
      await tapAndFill(input, String(expectedCount + (denomination === 1000 ? 1 : 0)));
    }
    await tapAndFill(secondReconciliationRow.locator(".digital-input"), (secondPartitionExpected.digitalCents / 100).toFixed(2));
    const secondPreview = await secondReconciliationRow.locator(".movement-amount").innerText();
    if (!secondPreview.includes("Difference: +₱1,000.00")) {
      throw new Error("The second existing partition did not receive an independent reconciliation preview: " + secondPreview);
    }
    await tapAndFill(page.locator("#descriptionInput"), "Balance reconciliation");
    await page.locator("#transactionSubmit").click();
    await openHomeScreen(page);
    await page.locator("#dashboardScreen.active").waitFor({ state: "visible" });
    const reconciliationEntries = await page.evaluate(async () => {
      const record = (await WalletStorage.getAllTransactions()).find(item => item.description === "Balance reconciliation");
      return record?.entries.map(entry => ({ account: entry.account, amount: entry.amount })) ?? [];
    });
    if (reconciliationEntries.length !== 2 ||
        new Set(reconciliationEntries.map(entry => entry.account)).size !== 2) {
      throw new Error("A multi-partition reconciliation must save both corrections as movements in one ordinary transaction: " + JSON.stringify(reconciliationEntries));
    }
    const reconciledSummaries = await page.evaluate(async () => {
      const summaries = await WalletStorage.getAccountSummaries();
      const byAccount = new Map(summaries.map(summary => [summary.account, summary]));
      return {
        first: byAccount.get("everyday wallet") ? {
          counts: byAccount.get("everyday wallet").counts,
          digitalCents: byAccount.get("everyday wallet").digitalCents
        } : null,
        second: byAccount.get("e2e physical destination") ? {
          counts: byAccount.get("e2e physical destination").counts,
          digitalCents: byAccount.get("e2e physical destination").digitalCents
        } : null
      };
    });
    if (!reconciledSummaries.first || reconciledSummaries.first.counts[0] !== 2 ||
        reconciledSummaries.first.digitalCents !== 10000 ||
        !reconciledSummaries.second ||
        reconciledSummaries.second.counts.some((count, index) =>
          count !== reconciliationStartingBalances.second.counts[index] + (index === 0 ? 1 : 0)) ||
        reconciledSummaries.second.digitalCents !== reconciliationStartingBalances.second.digitalCents) {
      throw new Error("Applying reconciliation must update both partition summaries to their counted balances before reload: " +
        JSON.stringify({ starting: reconciliationStartingBalances, actual: reconciledSummaries }));
    }
    // Finish the measured apply task before reload; reload replaces page instrumentation.
    await endUxTask();
    await page.reload();
    await page.locator("#dashboardScreen.active").waitFor({ state: "visible" });
    await page.evaluate(installUxInstrumentation);
    const reloadedSummaries = await page.evaluate(async () => {
      const summaries = await WalletStorage.getAccountSummaries();
      const byAccount = new Map(summaries.map(summary => [summary.account, summary]));
      return {
        first: byAccount.get("everyday wallet") ? {
          counts: byAccount.get("everyday wallet").counts,
          digitalCents: byAccount.get("everyday wallet").digitalCents
        } : null,
        second: byAccount.get("e2e physical destination") ? {
          counts: byAccount.get("e2e physical destination").counts,
          digitalCents: byAccount.get("e2e physical destination").digitalCents
        } : null
      };
    });
    if (JSON.stringify(reloadedSummaries) !== JSON.stringify(reconciledSummaries)) {
      throw new Error("Multi-partition reconciliation balances must survive an application reload: " +
        JSON.stringify({ beforeReload: reconciledSummaries, afterReload: reloadedSummaries }));
    }
    await openHistoryScreen(page);
    await page.locator("#ledgerScreen.active").waitFor({ state: "visible" });
    await tapAndFill(page.locator("#searchInput"), "Balance reconciliation");
    await page.locator("#ledgerTransactions .transaction-item").first().waitFor();
    if (!(await page.locator("#ledgerTransactions .transaction-item").first().innerText()).includes("Balance reconciliation")) {
      throw new Error("Saving the normal transaction form did not create a canonical reconciliation ledger entry.");
    }
    const savedReconciliation = page.locator("#ledgerTransactions .transaction-item").first();
    await savedReconciliation.locator(".transaction-breakdown summary").click();
    if (await savedReconciliation.locator(".transaction-breakdown-row").count() !== 2) {
      throw new Error("History did not retain both partition movements from the reconciliation transaction.");
    }
    await savedReconciliation.locator("[data-edit]").click();
    await page.locator("#editDialog[open]").waitFor();
    if (await page.locator("#editMovementRows .movement-card").count() !== 2) {
      throw new Error("The ordinary transaction editor could not reopen all reconciliation movements.");
    }
    await page.locator("#cancelEdit").click();
    await page.locator("#ledgerTransactions .transaction-item").first().locator("[data-delete]").click();
    await page.getByText("Transaction deleted").waitFor();
    await page.locator("#toast .toast-action").click();
    await page.locator("#ledgerTransactions").getByText("Balance reconciliation").waitFor();
    const reconciliationAfterUndo = await page.evaluate(async () =>
      (await WalletStorage.getAllTransactions()).filter(item => item.description === "Balance reconciliation").length
    );
    if (reconciliationAfterUndo !== 1) {
      throw new Error("Undo did not restore the ordinary reconciliation transaction and its grouped movements.");
    }
    await beginUxTask("find-delete-and-undo-transaction");
    await openHistoryScreen(page);
    await tapAndFill(page.locator("#searchInput"), "E2E savings transfer");
    const transaction = page.locator("#ledgerTransactions .transaction-item");
    await transaction.waitFor();
    await transaction.locator(".transaction-breakdown summary").click();
    if (await transaction.locator('[data-movement-mode="digital"]').count() !== 1 ||
        await transaction.locator('[data-movement-mode="cash"]').count() !== 1) {
      throw new Error("Grouped cross-media transfer movements must retain one digital source and one cash destination.");
    }
    await transaction.locator('[data-delete]').click();
    if (await page.evaluate(() => window.__uxActiveTask.confirmations) !== 0) throw new Error("Undoable transaction deletion must not require a blocking confirmation.");
    await page.getByText("Transaction deleted").waitFor();
    await page.locator("#toast .toast-action").click();
    await page.locator("#ledgerTransactions").getByText("E2E savings transfer").waitFor();
    await endUxTask();

    await page.reload();
    await page.locator("#recentTransactions").getByText("E2E edited opening balance").waitFor();
    await page.locator("#recentTransactions").getByText("E2E savings transfer").waitFor();
    await page.evaluate(installUxInstrumentation);



    await page.evaluate(() => {
      const dateInput = document.querySelector("#dateInput");
      dateInput.value = "";
      WalletUIController.showScreen("partitionDetailScreen", () => "2026-12-12");
    });
    if (!(await page.locator("#partitionDetailScreen").evaluate(element => element.classList.contains("active")))) {
      throw new Error("Partition detail navigation did not activate the detail screen.");
    }
    if (!(await page.locator("#backToPartitions").isVisible()) ||
        !(await page.locator("#partitionDetailScreen .back-to-overview").isVisible())) {
      throw new Error("Partition detail must expose contextual routes to All partitions and Overview.");
    }
    await page.evaluate(() => WalletUIController.showScreen("addScreen", () => "2026-12-12"));
    if (await page.locator("#dateInput").inputValue() !== "2026-12-12") {
      throw new Error("Opening Add did not initialize an empty date field.");
    }
    await page.locator("#closeAddButton").click();
    await page.locator("#addDialog").waitFor({ state: "hidden" });

    await page.evaluate(() => WalletUIController.toast("Synthetic failure action", {
      label: "Fail",
      run: async () => { throw new Error("synthetic failure"); }
    }));
    await page.locator("#toast .toast-action").click();
    await page.locator("#toast").getByText("Could not undo: synthetic failure").waitFor();
    if (!(await page.locator("#toast").evaluate(element => element.classList.contains("show")))) {
      throw new Error("Toast action failure feedback was hidden.");
    }

    await page.evaluate(() => {
      WalletUIController.toast("First timer");
      window.setTimeout(() => WalletUIController.toast("Second timer"), 1000);
    });
    await page.waitForTimeout(2400);
    const replacementToast = await page.locator("#toast").evaluate(element => ({
      text: element.textContent,
      visible: element.classList.contains("show")
    }));
    if (replacementToast.text !== "Second timer" || !replacementToast.visible) {
      throw new Error("An older toast timer hid a newer toast.");
    }
    await page.waitForTimeout(1100);
    if (await page.locator("#toast").evaluate(element => element.classList.contains("show"))) {
      throw new Error("The replacement toast did not expire after its own duration.");
    }

    await beginUxTask("zero-position-partition-history-and-reactivation");
    const moneyValue = value => Number(value.replace(/[^\\d.-]/g, ""));
    const balanceBeforeDormantTransfers = moneyValue(await page.locator("#totalBalance").innerText());
    const cashBeforeDormantTransfers = moneyValue(await page.locator("#totalCashBalance").innerText());
    const digitalBeforeDormantTransfers = moneyValue(await page.locator("#totalDigitalBalance").innerText());
    const submitDormantTransfer = async (description, source, destination, amount) => {
      await openAddDialog(page);
      await tapAndFill(page.locator("#descriptionInput"), description);
      const sourceMovement = page.locator("#movementRows .movement-card").first();
      await choosePartition(sourceMovement, source);
      const enterPartitionAmount = async (card, partitionName, value) => {
        if (partitionName !== "Dormant") {
          await tapAndFill(card.locator(".digital-input"), String(value));
          return;
        }
        let remaining = Math.abs(Number(value));
        const sign = Number(value) < 0 ? -1 : 1;
        for (const denomination of [1000, 500, 200, 100, 50, 20, 10, 5, 1]) {
          const count = Math.floor((remaining + 1e-9) / denomination);
          if (!count) continue;
          await tapAndFill(card.locator('[data-denom="' + denomination + '"]'), String(sign * count));
          remaining -= count * denomination;
        }
        if (remaining > 0.001) throw new Error("Dormant physical transfer amount cannot be represented in cash denominations: " + value);
      };
      await enterPartitionAmount(sourceMovement, source, -Number(amount));
      await page.locator("#addMovementButton").click();
      const destinationMovement = page.locator("#movementRows .movement-card").nth(1);
      await choosePartition(destinationMovement, destination);
      await enterPartitionAmount(destinationMovement, destination, Number(amount));
      if (!(await page.locator("#entryNet").innerText()).includes("0.00")) {
        throw new Error("A partition-to-partition transfer must balance in the normal transaction editor.");
      }
      await page.locator('#transactionForm button[type="submit"]').click();
      await openHomeScreen(page);
      await page.locator("#recentTransactions").getByText(description).waitFor();
    };
    await submitDormantTransfer("E2E dormant transfer out", "Everyday wallet", "Dormant", "100");
    await submitDormantTransfer("E2E dormant transfer back", "Dormant", "Everyday wallet", "100");
    await openPartitionsScreen(page);
    const inactiveSection = page.locator("#allAccounts details.inactive-partitions");
    await inactiveSection.waitFor();
    if (await inactiveSection.evaluate(element => element.open)) throw new Error("Inactive / history must be collapsed by default.");
    if (!(await inactiveSection.locator("summary").innerText()).includes("Inactive / history")) throw new Error("Inactive partition history must have a clear section label.");
    if (await page.locator('#accountGrid [data-open-partition="Dormant"]').count() !== 0) throw new Error("A zero-position historical partition must not appear in the active dashboard grid.");
    if (await page.locator("#accountCount").innerText() !== "2 partitions") throw new Error("The dashboard partition count must exclude zero-position history.");
    if (Math.abs(moneyValue(await page.locator("#totalBalance").innerText()) - balanceBeforeDormantTransfers) > 0.001) throw new Error("Hiding a zero-position partition changed the wallet total.");
    if (Math.abs(moneyValue(await page.locator("#totalCashBalance").innerText()) - cashBeforeDormantTransfers) > 0.001 ||
        Math.abs(moneyValue(await page.locator("#totalDigitalBalance").innerText()) - digitalBeforeDormantTransfers) > 0.001) {
      throw new Error("Balanced transfers changed aggregate cash or digital totals.");
    }
    await inactiveSection.locator("summary").click();
    await page.locator('#allAccounts [data-open-partition="Dormant"]').click();
    await page.locator("#partitionDetailScreen.active").waitFor();
    if (!(await page.locator("#partitionDetailBalance").innerText()).includes("0.00")) throw new Error("The inactive partition's historical detail should remain accessible at zero balance.");
    await page.locator("#partitionActivity").getByText("E2E dormant transfer out").waitFor();
    await page.locator("#partitionActivity").getByText("E2E dormant transfer back").waitFor();
    await page.locator("#partitionSeeAll").click();
    await page.locator("#ledgerScreen.active").waitFor();
    if (!(await page.locator("#accountFilters .selected").innerText()).includes("Dormant")) throw new Error("Inactive partition history must retain its account filter.");
    await page.waitForFunction(() => document.querySelectorAll("#ledgerTransactions .transaction-item").length === 2);
    await submitDormantTransfer("E2E dormant reactivation", "Dormant", "Everyday wallet", "25");
    await openPartitionsScreen(page);
    await page.waitForFunction(() => document.body.dataset.activeScreen === "accountsScreen");
    if (await page.locator("#allAccounts details.inactive-partitions").count() !== 0) throw new Error("A reactivated partition remained in inactive history.");
    await page.locator("#accountsScreen .back-to-overview").click();
    await page.locator('#accountGrid [data-open-partition="Dormant"]').waitFor();
    if (await page.locator("#accountCount").innerText() !== "3 partitions") throw new Error("A new movement did not automatically reactivate the zero-position partition.");
    if (Math.abs(moneyValue(await page.locator("#totalBalance").innerText()) - balanceBeforeDormantTransfers) > 0.001) throw new Error("Balanced reactivation transfer changed the aggregate wallet total.");
    await openHistoryScreen(page);
    await page.locator('#accountFilters [data-account="dormant"]').click();
    await page.waitForFunction(() => document.querySelectorAll("#ledgerTransactions .transaction-item").length === 3);
    await page.locator('#accountFilters [data-account="all"]').click();
    await endUxTask();

    const offlineContext = await browser.newContext({ serviceWorkers: "allow" });
    const offlinePage = await offlineContext.newPage();
    await offlinePage.addInitScript(() => {
      window.__serviceWorkerUpdateCalls = 0;
      const originalUpdate = ServiceWorkerRegistration.prototype.update;
      ServiceWorkerRegistration.prototype.update = function (...args) {
        window.__serviceWorkerUpdateCalls += 1;
        return Reflect.apply(originalUpdate, this, args);
      };
    });
    const offlineErrors = [];
    const offlineConsole = [];
    offlinePage.on("pageerror", error => offlineErrors.push(error.message));
    offlinePage.on("console", message => offlineConsole.push(message.text()));
    await offlinePage.goto("http://127.0.0.1:4173");
    await offlinePage.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    await offlinePage.evaluate(installUxInstrumentation);
    try {
      await offlinePage.waitForFunction(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return Boolean(registration && registration.active);
      }, null, { timeout: 15000 });
    } catch {
      const state = await offlinePage.evaluate(async () => {
        const supported = "serviceWorker" in navigator;
        const registration = supported ? await navigator.serviceWorker.getRegistration() : null;
        return {
          supported,
          secureContext: isSecureContext,
          controller: Boolean(navigator.serviceWorker?.controller),
          registration: registration ? {
            scope: registration.scope,
            active: registration.active?.state || null,
            installing: registration.installing?.state || null,
            waiting: registration.waiting?.state || null
          } : null
        };
      });
      throw new Error("Service worker did not activate: " + JSON.stringify(state) +
        "; page errors: " + offlineErrors.join("; ") +
        "; console: " + offlineConsole.join("; "));
    }
    const firstInstallNotice = offlinePage.locator("#appUpdateNotice");
    if (await firstInstallNotice.isVisible()) throw new Error("First service-worker installation must not show an update notice.");
    await offlinePage.waitForFunction(() => window.__serviceWorkerUpdateCalls >= 1, null, { timeout: 10000 });
    const foregroundUpdateChecks = await offlinePage.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error("The app did not retain its service-worker registration.");
      const initialChecks = window.__serviceWorkerUpdateCalls;
      window.__serviceWorkerUpdateCalls = 0;
      document.dispatchEvent(new Event("visibilitychange"));
      return { initialChecks, visibilityState: document.visibilityState };
    });
    if (foregroundUpdateChecks.visibilityState !== "visible") throw new Error("The foreground update check requires a visible document.");
    await offlinePage.waitForFunction(() => window.__serviceWorkerUpdateCalls === 1, null, { timeout: 5000 });
    await offlinePage.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 10000 });
    await offlinePage.reload();
    await offlinePage.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 10000 });
    await offlinePage.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    if (await firstInstallNotice.isVisible()) throw new Error("A controlled page without a replacement worker must not show an update notice.");
    await offlinePage.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event("controllerchange")));
    await firstInstallNotice.waitFor({ state: "visible", timeout: 3000 });
    await assertTouchTarget(offlinePage.locator("#reloadAppButton"), "Reload app");
    await Promise.all([
      offlinePage.waitForNavigation({ waitUntil: "domcontentloaded" }),
      offlinePage.locator("#reloadAppButton").click()
    ]);
    await offlinePage.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 10000 });
    if (await firstInstallNotice.isVisible()) throw new Error("The explicit update reload did not clear the update notice.");
    await offlinePage.evaluate(installUxInstrumentation);
    const cachedShell = await offlinePage.evaluate(async () => {
      const names = await caches.keys();
      const appShellCaches = names.filter(name => /^wallet-money-tracker-v\d+$/.test(name));
      if (appShellCaches.length !== 1) return { names, appShellName: null, paths: [] };
      const current = await caches.open(appShellCaches[0]);
      const paths = (await current.keys()).map(request => new URL(request.url).pathname);
      return { names, appShellName: appShellCaches[0], paths };
    });
    const requiredShell = ["/", "/index.html", "/manifest.json", "/css/app.css", "/js/domain.js", "/js/storage.js", "/js/view.js", "/js/movement-form.js", "/js/ui-controller.js", "/js/reconciliation-controller.js", "/js/transaction-controller.js", "/js/app.js", "/icons/icon.svg", "/icons/icon-192.png", "/icons/icon-512.png"];
    if (!cachedShell.appShellName) throw new Error("Exactly one versioned app-shell cache must be created. Found: " + JSON.stringify(cachedShell.names));
    if (requiredShell.some(path => !cachedShell.paths.includes(path))) throw new Error("The service worker did not cache every required app-shell asset.");
    if (cachedShell.paths.some(path => path.includes("existing-google-sheets") || path.includes("historical"))) throw new Error("A historical data export was included in the app-shell cache.");
    await openPartitionsScreen(offlinePage);
    await offlinePage.locator("#managePartitionsButton").click();
    await offlinePage.locator("#newPartitionName").fill("Offline test wallet");
    await offlinePage.locator("#newPartitionType").selectOption("digital");
    await offlinePage.locator("#createPartitionButton").click();
    await offlinePage.waitForFunction(() => [...document.querySelectorAll(".partition-manager-row")].some(row => row.textContent.includes("Offline test wallet")), null, { timeout: 10000 });
    await offlinePage.locator("#newPartitionName").fill("Savings");
    await offlinePage.locator("#newPartitionType").selectOption("mixed");
    await offlinePage.locator("#createPartitionButton").click();
    await offlinePage.waitForFunction(() => [...document.querySelectorAll(".partition-manager-row")].some(row => row.textContent.includes("Savings")), null, { timeout: 10000 });
    await offlinePage.locator("#closePartitionManager").click();
    await offlinePage.evaluate(() => window.__uxBeginTask("create-simple-digital-transaction"));
    await openAddDialog(offlinePage);
    await tapAndFill(offlinePage.locator("#descriptionInput"), "Offline persistence check");
    await tapAndFill(offlinePage.locator("#dateInput"), "2026-01-02");
    const offlineMovement = offlinePage.locator("#movementRows .movement-card").first();
    await choosePartition(offlineMovement, "Offline test wallet");
    await tapAndFill(offlineMovement.locator(".digital-input"), "42.50");
    await offlinePage.locator('#transactionForm button[type="submit"]').click();
    await offlinePage.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("42.50"));
    auxiliaryUxMetrics.push(await offlinePage.evaluate(() => window.__uxEndTask()));
    await offlineContext.setOffline(true);
    await offlinePage.reload({ waitUntil: "domcontentloaded" });
    await offlinePage.locator("#totalBalance").waitFor({ state: "attached", timeout: 10000 });
    await offlinePage.locator("#movementRows .movement-card").first().waitFor({ state: "attached", timeout: 10000 });
    await offlinePage.evaluate(installUxInstrumentation);
    await offlinePage.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("42.50"));
    await offlinePage.locator("#recentTransactions").getByText("Offline persistence check").waitFor();
    if (offlineErrors.length) throw new Error("Offline service-worker browser errors: " + offlineErrors.join("; "));
    await offlineContext.setOffline(false);
    await offlinePage.evaluate(() => window.__uxBeginTask("create-cash-only-transaction"));
    await openAddDialog(offlinePage);
    await tapAndFill(offlinePage.locator("#descriptionInput"), "Cash-only entry check");
    const cashOnlyMovement = offlinePage.locator("#movementRows .movement-card").first();
    if (await cashOnlyMovement.locator(".account-input").inputValue() !== "Offline test wallet") {
      throw new Error("New transactions must preselect the highest-ranked active partition.");
    }
    if (await cashOnlyMovement.locator(".movement-mode").count()) throw new Error("Cash-only entry must not require a payment mode.");
    await cashOnlyMovement.locator(".new-partition-button").click();
    await tapAndFill(cashOnlyMovement.locator(".new-partition-input"), "Offline cash wallet");
    await cashOnlyMovement.locator(".confirm-new-partition").click();
    if (await cashOnlyMovement.locator(".account-input").inputValue() !== "Offline cash wallet") throw new Error("New cash partition was not selected.");
    if (await cashOnlyMovement.locator(".partition-type-field").count() !== 0) throw new Error("Partition type controls must not exist in transaction entry.");
    await tapAndFill(cashOnlyMovement.locator('[data-denom="1000"]'), "1");
    await offlinePage.locator('#transactionForm button[type="submit"]').click();
    await offlinePage.waitForFunction(() => {
      const total = document.querySelector("#totalBalance")?.textContent || "";
      const error = document.querySelector("#formError")?.textContent || "";
      return total.includes("1,042.50") || Boolean(error.trim());
    }, null, { timeout: 10000 });
    const offlineTotal = await offlinePage.locator("#totalBalance").innerText();
    const offlineError = await offlinePage.locator("#formError").innerText();
    if (!offlineTotal.includes("1,042.50")) throw new Error("Second offline transaction failed: " + offlineError);
    auxiliaryUxMetrics.push(await offlinePage.evaluate(() => window.__uxEndTask()));

    await offlinePage.evaluate(() => window.__uxBeginTask("normal-editor-composes-balanced-movements"));
    await openAddDialog(offlinePage);
    await tapAndFill(offlinePage.locator("#descriptionInput"), "Compose balanced offline movement");
    if (await offlinePage.locator("#guidedTransferButton, #guidedTransferPanel").count() !== 0) {
      throw new Error("The normal transaction editor must not expose a separate guided-transfer flow.");
    }
    const valuedMovement = offlinePage.locator("#movementRows .movement-card").first();
    if (await valuedMovement.locator(".account-input").inputValue() !== "Offline cash wallet") {
      throw new Error("A new transaction must preselect the highest-ranked active partition by frequency, recency, amount, then name.");
    }
    await tapAndFill(valuedMovement.locator('[data-denom="1"]'), "-1");
    await offlinePage.locator("#addMovementButton").click();
    const offsetMovement = offlinePage.locator("#movementRows .movement-card").nth(1);
    await choosePartition(offsetMovement, "Savings");
    await tapAndFill(offsetMovement.locator(".digital-input"), "1");
    if (!(await offlinePage.locator("#entryNet").innerText()).includes("0.00")) {
      throw new Error("The normal editor must compose an exactly balanced multi-partition transaction.");
    }
    if (await offlinePage.locator("#movementRows .movement-card").count() !== 2) {
      throw new Error("The normal editor must retain both partition movements.");
    }
    await offlinePage.locator('#transactionForm button[type="submit"]').click();
    await openHomeScreen(offlinePage);
    await offlinePage.locator("#recentTransactions").getByText("Compose balanced offline movement").waitFor();
    auxiliaryUxMetrics.push(await offlinePage.evaluate(() => window.__uxEndTask()));
    await offlineContext.close();

    const migrationContext = await browser.newContext({ serviceWorkers: "block" });
    const seedPage = await migrationContext.newPage();
    await seedPage.route("**/js/app.js", route => route.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
    await seedPage.goto("http://127.0.0.1:4173");
    const legacyRecords = [
      { id: "legacy-yearless", date: "Sun, Jan 4", description: "Legacy yearless record", entries: [{ account: "Wallet", counts: [0,0,0,0,0,0,0,0,0], digital: 12.34 }], imported: true, sourceRow: 4 },
      { id: "legacy-invalid", date: "2026-01-05", description: "Repairable record", entries: [{ account: "", counts: [0,0,0,0,0,0,0,0,0], digital: 0 }] }
    ];
    await seedPage.evaluate(records => new Promise((resolve, reject) => {
      const request = indexedDB.open("wallet-money-tracker", 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("transactions", { keyPath: "id" });
        db.createObjectStore("metadata", { keyPath: "key" });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("transactions", "readwrite");
        for (const record of records) tx.objectStore("transactions").put(record);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    }), legacyRecords);
    const migrationPage = await migrationContext.newPage();
    await migrationPage.goto("http://127.0.0.1:4173");
    await migrationPage.locator("#accountGrid").getByText(/Unable to load your tracker/).waitFor();
    const failedUpgradeState = await seedPage.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open("wallet-money-tracker", 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const store = db.transaction("transactions", "readonly").objectStore("transactions");
        const state = { version: db.version, stores: Array.from(db.objectStoreNames), indexes: Array.from(store.indexNames) };
        db.close();
        resolve(state);
      };
    }));
    if (failedUpgradeState.version !== 1 || failedUpgradeState.stores.includes("accountSummaries") || failedUpgradeState.indexes.length !== 0) {
      throw new Error("A failed IndexedDB migration left partial schema changes: " + JSON.stringify(failedUpgradeState));
    }
    await seedPage.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open("wallet-money-tracker", 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("transactions", "readwrite");
        const store = tx.objectStore("transactions");
        const get = store.get("legacy-invalid");
        get.onsuccess = () => {
          const record = get.result;
          record.entries[0].account = "Wallet";
          store.put(record);
        };
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    }));
    await migrationPage.reload();
    await migrationPage.waitForFunction(() => document.querySelector("#totalBalance")?.textContent.includes("12.34"));
    const migratedState = await migrationPage.evaluate(async () => ({
      count: await WalletStorage.getTransactionCount(),
      summaries: await WalletStorage.getAccountSummaries(),
      historical: await WalletStorage.getMeta("hasHistoricalData"),
      yearless: await WalletStorage.getTransaction("legacy-yearless")
    }));
    if (migratedState.count !== 2 || migratedState.summaries.length !== 1 ||
        migratedState.summaries[0].account !== "wallet" || migratedState.summaries[0].displayName !== "Wallet" || migratedState.summaries[0].transactionCount !== 2 || migratedState.summaries[0].digitalCents !== 1234 ||
        migratedState.historical !== true || migratedState.yearless.date !== "Sun, Jan 4" ||
        migratedState.yearless.dateKey !== "2026-01-04") {
      throw new Error("The retried IndexedDB migration did not preserve source data and rebuild derived state: " + JSON.stringify(migratedState));
    }
    await migrationContext.close();

    // The 50k synthetic ledger stress case remains available on demand, but is not part of the fast Firefox mobile-PWA iteration loop.
    if (process.env.RUN_LARGE_HISTORY_BENCHMARK === "1") {
    const largeHistoryContext = await browser.newContext({ serviceWorkers: "block" });
    const largeSeedPage = await largeHistoryContext.newPage();
    await largeSeedPage.route("**/js/app.js", route => route.fulfill({ status: 200, contentType: "text/javascript", body: "" }));
    await largeSeedPage.goto("http://127.0.0.1:4173");
    await largeSeedPage.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open("wallet-money-tracker", 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        const transactions = db.createObjectStore("transactions", { keyPath: "id" });
        transactions.createIndex("byDate", "dateKey");
        transactions.createIndex("byAccountDate", "accountDateKeys", { multiEntry: true });
        transactions.createIndex("byRecent", "sortKey");
        db.createObjectStore("metadata", { keyPath: "key" });
        db.createObjectStore("accountSummaries", { keyPath: "account" });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(["transactions", "metadata", "accountSummaries"], "readwrite");
        const transactions = tx.objectStore("transactions");
        const account = "Wallet";
        const accountKey = Array.from(account, character => character.charCodeAt(0).toString(16).padStart(4, "0")).join("");
        for (let index = 0; index < 50000; index++) {
          const date = new Date(2026, 0, 1 + index % 365, 12);
          const dateKey = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
          const createdAt = new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString();
          transactions.put({
            id: "large-" + index,
            date: dateKey,
            dateKey,
            description: "Synthetic " + dateKey,
            entries: [{ account, counts: [0,0,0,0,0,0,0,0,0], digital: 1 }],
            createdAt,
            sortKey: "1|" + createdAt,
            accountDateKeys: [accountKey + "|" + dateKey]
          });
        }
        tx.objectStore("metadata").put({ key: "transactionCount", value: 50000 });
        tx.objectStore("metadata").put({ key: "hasHistoricalData", value: false });
        tx.objectStore("metadata").put({ key: "legacyImportComplete", value: true });
        tx.objectStore("accountSummaries").put({
          account,
          counts: [0,0,0,0,0,0,0,0,0],
          digitalCents: 5000000,
          transactionCount: 50000
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
    }));
    const largeHistoryPage = await largeHistoryContext.newPage();
    await largeHistoryPage.addInitScript(() => {
      window.__fullLedgerReads = 0;
      const originalGetAll = IDBObjectStore.prototype.getAll;
      IDBObjectStore.prototype.getAll = function (...args) {
        if (this.name === "transactions" && args[1] === undefined && (args.length === 0 || args[0] == null)) window.__fullLedgerReads++;
        return originalGetAll.apply(this, args);
      };
    });
    const largeHistoryPageErrors = [];
    const largeHistoryResponses = [];
    const largeHistoryFailedRequests = [];
    largeHistoryPage.on("pageerror", error => largeHistoryPageErrors.push(error.message));
    largeHistoryPage.on("console", message => {
      if (message.type() === "error") largeHistoryPageErrors.push(message.text());
    });
    largeHistoryPage.on("response", response => {
      if (["/js/app.js", "/js/storage.js", "/js/domain.js"].some(path => response.url().endsWith(path))) {
        largeHistoryResponses.push({ url: response.url(), status: response.status() });
      }
    });
    largeHistoryPage.on("requestfailed", request => {
      if (["/js/app.js", "/js/storage.js", "/js/domain.js"].some(path => request.url().endsWith(path))) {
        largeHistoryFailedRequests.push({ url: request.url(), error: request.failure()?.errorText || null });
      }
    });
    const largeHistoryStartedAt = Date.now();
    await largeHistoryPage.goto("http://127.0.0.1:4173");
    try {
      // This one-time atomic v2→v3 upgrade gets a measured 60s budget for 50k records.
      await largeHistoryPage.waitForFunction(() => {
        const balance = document.querySelector("#totalBalance");
        return Boolean(balance && balance.textContent.includes("50,000.00"));
      }, null, { polling: 100, timeout: 60_000 });
      const largeHistoryBalance = largeHistoryPage.locator("#totalBalance");
      const largeHistoryBalanceText = await largeHistoryBalance.innerText();
      if (!largeHistoryBalanceText.includes("50,000.00") || !(await largeHistoryBalance.isVisible())) {
        throw new Error("50k-history balance text did not become visible after the readiness predicate resolved.");
      }
      const largeHistoryStartupMs = Date.now() - largeHistoryStartedAt;
      console.log("LARGE_HISTORY_STARTUP_MS=" + largeHistoryStartupMs);
      if (largeHistoryStartupMs > 60_000) throw new Error("50k-history startup exceeded its 60s migration budget.");
    } catch (error) {
      const startupSnapshot = await largeHistoryPage.evaluate(async () => {
        const openRequest = indexedDB.open("wallet-money-tracker");
        const db = await new Promise((resolve, reject) => {
          openRequest.onsuccess = () => resolve(openRequest.result);
          openRequest.onerror = () => reject(openRequest.error);
        });
        const tx = db.transaction(["transactions", "accountSummaries", "metadata"], "readonly");
        const requestValue = request => new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const [transactionRows, summaries, transactionCount, historical, indexCounts] = await Promise.all([
          requestValue(tx.objectStore("transactions").count()),
          requestValue(tx.objectStore("accountSummaries").getAll()),
          requestValue(tx.objectStore("metadata").get("transactionCount")),
          requestValue(tx.objectStore("metadata").get("hasHistoricalData")),
          Promise.all(["byDate", "byAccountDate", "byRecent"].map(name =>
            requestValue(tx.objectStore("transactions").index(name).count()).then(count => ({ name, count }))
          ))
        ]);
        const probe = async promise => Promise.race([
          promise.then(value => ({ ok: true, value })).catch(error => ({ ok: false, error: error.message })),
          new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), 2000))
        ]);
        const [summaryProbe, recentProbe, countProbe] = await Promise.all([
          probe(window.WalletStorage.getAccountSummaries().then(rows => ({ count: rows.length, first: rows[0] || null }))),
          probe(window.WalletStorage.getRecentTransactions(50).then(rows => ({ count: rows.length, firstId: rows[0]?.id || null }))),
          probe(window.WalletStorage.getTransactionCount())
        ]);
        const result = {
          readyState: document.readyState,
          balanceText: document.querySelector("#totalBalance")?.textContent || null,
          balanceElement: (() => {
            const balance = document.querySelector("#totalBalance");
            if (!balance) return null;
            const style = window.getComputedStyle(balance);
            const rect = balance.getBoundingClientRect();
            return {
              text: balance.textContent,
              rect: { width: rect.width, height: rect.height },
              display: style.display,
              visibility: style.visibility,
              opacity: style.opacity,
              activeDashboard: document.querySelector("#dashboardScreen")?.classList.contains("active") || false
            };
          })(),
          bodyText: document.body.innerText.slice(0, 1800),
          databaseVersions: typeof indexedDB.databases === "function" ? await indexedDB.databases() : [],
          transactionRows,
          summaries,
          transactionCount,
          historical,
          indexCounts,
          storageProbes: { summaryProbe, recentProbe, countProbe },
          appScripts: Array.from(document.scripts).map(script => script.src).filter(Boolean),
          appRuntime: {
            domain: typeof window.WalletDomain,
            storage: typeof window.WalletStorage
          }
        };
        db.close();
        return result;
      });
      throw new Error("50k-history startup did not render the migrated balance: " +
        JSON.stringify({ cause: error.message, pageErrors: largeHistoryPageErrors, responses: largeHistoryResponses, failedRequests: largeHistoryFailedRequests, startupSnapshot }));
    }
    // Balance rendering precedes the end of app initialization; wait for the form row
    // so the screen-navigation event handlers are guaranteed to be installed.
    await largeHistoryPage.locator("#movementRows .movement-card").first().waitFor({ state: "attached" });
    const largeStartupReads = await largeHistoryPage.evaluate(() => window.__fullLedgerReads);
    if (largeStartupReads !== 0) throw new Error("50k-history startup materialized the entire transaction store.");
    await openHistoryScreen(largeHistoryPage);
    await largeHistoryPage.locator("#ledgerScreen.active").waitFor({ state: "visible" });
    await largeHistoryPage.locator("#historyMonth").waitFor({ state: "visible" });
    await tapAndFill(largeHistoryPage.locator("#historyMonth"), "2026-03");
    await largeHistoryPage.locator("#historyMonth").dispatchEvent("change");
    await largeHistoryPage.waitForFunction(() => /^50 of [1-9][0-9,]{2,} transactions shown$/.test(document.querySelector("#ledgerSummary")?.textContent || ""));
    if (await largeHistoryPage.locator("#ledgerTransactions .transaction-item").count() !== 50) {
      throw new Error("A 50k ledger date period did not render its first transparent chunk.");
    }
    if (await largeHistoryPage.locator("#loadMoreTransactions").isHidden()) throw new Error("Date-period pagination hid the remaining historical records.");
    await largeHistoryPage.locator("#loadMoreTransactions").click();
    await largeHistoryPage.waitForFunction(() => /^100 of [1-9][0-9,]{2,} transactions shown$/.test(document.querySelector("#ledgerSummary")?.textContent || ""));
    await tapAndFill(largeHistoryPage.locator("#searchInput"), "Synthetic 2026-03-15");
    await largeHistoryPage.waitForFunction(() => /^50 of [1-9][0-9]{2,} transactions shown$/.test(document.querySelector("#ledgerSummary")?.textContent || ""));
    const largeSearchState = await largeHistoryPage.evaluate(() => ({
      fullLedgerReads: window.__fullLedgerReads,
      count: document.querySelectorAll("#ledgerTransactions .transaction-item").length,
      summary: document.querySelector("#ledgerSummary").textContent
    }));
    if (largeSearchState.fullLedgerReads !== 0 || largeSearchState.count !== 50 || !/50 of 1[0-9]{2} transactions shown/.test(largeSearchState.summary)) {
      throw new Error("50k date/search query did not remain bounded and complete: " + JSON.stringify(largeSearchState));
    }

    await tapAndFill(largeHistoryPage.locator("#dateFromFilter"), "2026-03-15");
    await tapAndFill(largeHistoryPage.locator("#dateToFilter"), "2026-03-15");
    await largeHistoryPage.locator("#dateToFilter").dispatchEvent("change");
    await largeHistoryPage.waitForFunction(() => document.querySelector("#ledgerSummary")?.textContent === "50 of 137 transactions shown");
    await largeHistoryPage.locator('#accountFilters [data-account="wallet"]').click();
    await largeHistoryPage.waitForFunction(() => document.querySelector("#ledgerSummary")?.textContent === "50 of 137 transactions shown");
    const combinedHistoryState = await largeHistoryPage.evaluate(() => ({
      fullLedgerReads: window.__fullLedgerReads,
      count: document.querySelectorAll("#ledgerTransactions .transaction-item").length,
      summary: document.querySelector("#ledgerSummary").textContent,
      selectedAccount: document.querySelector("#accountFilters .selected")?.textContent?.trim()
    }));
    if (combinedHistoryState.fullLedgerReads !== 0 || combinedHistoryState.count !== 50 ||
        combinedHistoryState.summary !== "50 of 137 transactions shown" ||
        combinedHistoryState.selectedAccount !== "Wallet") {
      throw new Error("50k inclusive date range, search, and account filters did not compose as a bounded query: " +
        JSON.stringify(combinedHistoryState));
    }
    await largeHistoryContext.close();
    }


    if (failures.length) throw new Error("Browser errors: " + failures.join("; "));
    const uxMetrics = [...await page.evaluate(() => window.__uxResults), ...auxiliaryUxMetrics];
    if (uxMetrics.length !== 10) throw new Error("Expected ten instrumented UX tasks, including inactive-partition history/reactivation; received " + uxMetrics.length);
    if (uxMetrics.some(metric => !metric.completed || !Number.isFinite(metric.taps) ||
        !Number.isFinite(metric.elapsedMs) || metric.errors !== 0)) {
      throw new Error("UX benchmark emitted an incomplete or invalid task metric: " + JSON.stringify(uxMetrics));
    }
    const uxBaseline = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/ux/baseline.json"), "utf8"));
    const transferBefore = uxBaseline.tasks.find(task => task.name === uxBaseline.target.task);
    const transferAfter = uxMetrics.find(task => task.name === "create-balanced-multi-partition-transaction");
    if (!transferBefore || !transferAfter) {
      throw new Error("The historical transfer baseline and current normal-editor transfer metric must both exist.");
    }
    if (transferAfter.confirmations !== 0) {
      throw new Error("A balanced normal-editor transfer must not require a redundant normal movement confirmation.");
    }
    const normalEditorTask = uxMetrics.find(task => task.name === "normal-editor-composes-balanced-movements");
    if (!normalEditorTask || normalEditorTask.confirmations !== 0) {
      throw new Error("Composing balanced movements in the normal editor must not trigger a guided-transfer confirmation.");
    }
    process.stdout.write("UX_BENCHMARK " + JSON.stringify({
      schemaVersion: 1,
      commit: process.env.GITHUB_SHA || "local",
      timing: "Playwright elapsed-time proxy, not human task time",
      interactionDefinition: "explicit control clicks before each fill/select action, other clicks, and confirmation dialogs",
      tasks: uxMetrics
    }) + "\n");
    process.stdout.write("UX_BENCHMARK_COMPARISON " + JSON.stringify({
      task: "create-balanced-multi-partition-transaction",
      historicalBaselineTask: uxBaseline.target.task,
      historicalBaselineTaps: transferBefore.taps,
      currentTaps: transferAfter.taps,
      tapDelta: transferAfter.taps - transferBefore.taps,
      historicalBaselineConfirmations: transferBefore.confirmations,
      currentConfirmations: transferAfter.confirmations,
      normalEditorConfirmations: normalEditorTask.confirmations
    }) + "\n");
    process.stdout.write("PASS: browser end-to-end flow (create, edit, transfer, persistence, reconciliation, delete/undo, service-worker offline shell and IndexedDB persistence).\\n");
  } finally {
    const cleanup = [];
    if (devContext) cleanup.push(devContext.close());
    if (devServer) cleanup.push(devServer.close());
    if (context) cleanup.push(context.close());
    const cleanupResults = await Promise.allSettled(cleanup);
    try {
      if (browser) await browser.close();
    } finally {
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    }
    const cleanupFailure = cleanupResults.find(result => result.status === "rejected");
    if (cleanupFailure) throw cleanupFailure.reason;
  }
}
main(firefox).then(() => main(chromium)).catch(error => { console.error(error); process.exitCode = 1; });
