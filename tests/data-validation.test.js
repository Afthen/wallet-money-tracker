const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { moneyNumber, numeric, validateBackup, validateTransactionRecord, entryAmount, transactionNet, planBackupRestore, parseLegacyTSV, localDateString, getAccountComposition, getTotalComposition, getRecentDescriptions, transactionDateKey, matchesDateRange, buildDigitalTransfer, calculateCashReconciliation, inferMovementMode } = require("../js/app.js");

const validRecord = (overrides = {}) => ({
  id: "t-1",
  date: "2026-12-11",
  description: "Transfer",
  entries: [
    { account: "Cash envelope / travel", counts: [0,0,0,0,1,0,0,0,0], digital: 12.5, amount: 62.5 },
    { account: "Bank", counts: [0,0,0,0,0,0,0,0,0], digital: -62.5, amount: -62.5 }
  ],
  imported: false,
  createdAt: "2026-12-11T00:00:00.000Z",
  ...overrides
});

test("preserves numeric and currency parser semantics", () => {
  assert.equal(numeric(null), 0);
  assert.equal(numeric(undefined), 0);
  assert.equal(numeric(" 12.5 "), 12.5);
  assert.equal(numeric(""), 0);
  assert.equal(numeric("not a number"), 0);
  assert.equal(numeric("Infinity"), 0);
  assert.equal(moneyNumber(null), 0);
  assert.equal(moneyNumber("   "), 0);
  assert.equal(moneyNumber("—"), 0);
  assert.equal(moneyNumber("-"), 0);
  assert.equal(moneyNumber("₱1,234.56"), 1234.56);
  assert.equal(moneyNumber("(₱1,234.56)"), -1234.56);
  assert.equal(moneyNumber("-₱1,234.56"), -1234.56);
  assert.equal(moneyNumber("1,234"), 1234);
  assert.equal(moneyNumber("not money"), 0);
  assert.equal(moneyNumber("Infinity"), 0);
});

test("accepts supported backup and preserves arbitrary partition names and grouped movements", () => {
  const records = validateBackup({ app: "Wallet Money Tracker", version: 1, transactions: [validRecord()] });
  assert.equal(records.length, 1);
  assert.equal(records[0].entries[0].account, "Cash envelope / travel");
  assert.equal(records[0].entries.length, 2);
  assert.equal(records[0].entries[0].amount, 62.5);
  assert.equal(transactionNet(records[0]), 0);
});

test("rejects unsupported backup schema", () => {
  assert.throws(() => validateBackup({ app: "Other", version: 1, transactions: [] }), /supported/);
  assert.throws(() => validateBackup({ app: "Wallet Money Tracker", version: 2, transactions: [] }), /supported/);
  assert.throws(() => validateBackup({ app: "Wallet Money Tracker", version: 1, transactions: {} }), /supported/);
});

test("rejects duplicate transaction ids before restore can write anything", () => {
  assert.throws(() => validateBackup({ app: "Wallet Money Tracker", version: 1, transactions: [validRecord(), validRecord()] }), /duplicate/);
});

test("rejects non-object transactions and invalid movement records", () => {
  assert.throws(() => validateTransactionRecord(null), /transaction must be an object/);
  assert.throws(() => validateTransactionRecord([]), /transaction must be an object/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [null] }), /Movement 1 is invalid/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: " ", counts: Array(9).fill(0), digital: 0 }] }), /needs a partition name/);
});

test("normalizes validated records without mutating caller-owned input", () => {
  const input = validRecord({
    description: "  Transfer  ",
    entries: [{ account: "  Wallet  ", counts: Array(9).fill(0), digital: "0.29", amount: 999 }]
  });
  const before = structuredClone(input);
  const output = validateTransactionRecord(input);
  assert.deepEqual(input, before);
  assert.equal(output.description, "Transfer");
  assert.equal(output.entries[0].account, "Wallet");
  assert.equal(output.entries[0].amount, 0.29);
});

test("rejects missing fields, malformed denominations, and non-finite amounts", () => {
  assert.throws(() => validateTransactionRecord({ ...validRecord(), description: " " }), /description/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: [1], digital: 0 }] }), /nine/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: Array(9).fill(0), digital: "NaN" }] }), /finite/);
  const cashOutflow = validateTransactionRecord({ ...validRecord(), entries: [{ account: "Wallet", counts: [-1,0,0,0,0,0,0,0,0], digital: 0 }] });
  assert.equal(cashOutflow.entries[0].amount, -1000);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: [0.5,0,0,0,0,0,0,0,0], digital: 0 }] }), /whole numbers/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: [null,0,0,0,0,0,0,0,0], digital: 0 }] }), /whole numbers/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: Array(9).fill(0), digital: null }] }), /finite/);
  const unsafeCashCounts = [Number.MAX_SAFE_INTEGER,0,0,0,0,0,0,0,0];
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: unsafeCashCounts, digital: 0 }] }), /safe integer range/);
  assert.throws(() => validateBackup({ app: "Wallet Money Tracker", version: 1, transactions: [validRecord({ entries: [{ account: "x", counts: unsafeCashCounts, digital: 0 }] })] }), /safe integer range/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: Array(9).fill(0), digital: Number.MAX_VALUE }] }), /safe precision range/);
  assert.throws(() => validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: Array(9).fill(0), digital: 0.001 }] }), /whole cents/);
  assert.equal(validateTransactionRecord({ ...validRecord(), entries: [{ account: "x", counts: Array(9).fill(0), digital: 0.29 }] }).entries[0].amount, 0.29);
});

test("recalculates movement amounts from denomination counts and digital amount", () => {
  const record = validateTransactionRecord(validRecord());
  assert.equal(entryAmount(record.entries[0]), 62.5);
  assert.equal(record.entries[1].amount, -62.5);
  assert.equal(transactionNet(record), 0);
  assert.equal(entryAmount({ counts: "invalid", digital: "not money" }), 0);
  assert.equal(entryAmount({ counts: [1, ...Array(8).fill(0)], digital: -0.5 }), 999.5);
  assert.equal(transactionNet({ entries: [{ counts: Array(9).fill(0), digital: 2 }, { counts: Array(9).fill(0), digital: -2 }] }), 0);
});

test("preserves imported history metadata during validation", () => {
  const imported = validRecord({ imported: true, sourceRow: 27, sourceNetAmount: 40 });
  const checked = validateTransactionRecord(imported);
  assert.equal(checked.imported, true);
  assert.equal(checked.sourceRow, 27);
  assert.equal(checked.sourceNetAmount, 40);
});

test("backup validation accepts an empty version-one backup", () => {
  assert.deepEqual(validateBackup({ app: "Wallet Money Tracker", version: 1, transactions: [] }), []);
});

test("restore equality is independent of nested object property order", () => {
  const record = validRecord();
  const reordered = Object.fromEntries(Object.entries(record).reverse());
  reordered.entries = record.entries.map(entry => Object.fromEntries(Object.entries(entry).reverse()));
  const plan = planBackupRestore([record], [reordered]);
  assert.equal(plan.skipped, 1);
  assert.deepEqual(plan.toAdd, []);
});

test("restore planning skips identical ids and adds only new records", () => {
  const existing = [validRecord()];
  const incoming = [validRecord(), validRecord({ id: "t-2", description: "New entry" })];
  const plan = planBackupRestore(existing, incoming);
  assert.equal(plan.skipped, 1);
  assert.deepEqual(plan.toAdd.map(record => record.id), ["t-2"]);
});

test("legacy import merge planning protects existing local records from ID collisions", () => {
  const existing = [validRecord({ id: "legacy-1", description: "Local record" })];
  const incoming = [validRecord({ id: "legacy-1", description: "Different imported row" })];
  assert.throws(() => planBackupRestore(existing, incoming), /id conflict/);
  const same = planBackupRestore([validRecord({ id: "legacy-1" })], [validRecord({ id: "legacy-1" })]);
  assert.equal(same.toAdd.length, 0);
  assert.equal(same.skipped, 1);
});

test("restore planning rejects conflicting ids without producing a write plan", () => {
  const existing = [validRecord()];
  const conflict = validRecord({ description: "Different transaction" });
  assert.throws(() => planBackupRestore(existing, [conflict]), /id conflict/);
});

test("reconciles grouped movements from a synthetic spreadsheet fixture", () => {
  const zero = Array(9).fill(0);
  const row = (date, description, partition, counts, digital, amount, net) =>
    [date, description, partition, ...counts, digital, amount, net].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Mon, Jan 1", "Opening transfer", "Wallet", [0,0,0,0,1,0,0,0,0], 0, 50, 0),
    row("", "", "Bank", zero, -50, -50, 0),
    row("Tue, Jan 2", "Coffee", "Wallet", zero, -10, -10, -10),
    row("Wed, Jan 3", "Savings", "Bank", zero, 25, 25, 25)
  ].join("\n");
  const transactions = parseLegacyTSV(source);
  const balances = {};
  let movements = 0;
  for (const item of transactions) {
    for (const entry of item.entries) {
      movements++;
      balances[entry.account] = (balances[entry.account] || 0) + entryAmount(entry);
    }
  }
  const ending = Object.fromEntries(Object.entries(balances).map(([name, amount]) => [name, Number(amount.toFixed(2))]));
  assert.equal(transactions.length, 3);
  assert.equal(movements, 4);
  assert.equal(Object.keys(balances).length, 2);
  assert.deepEqual(ending, { Wallet: 40, Bank: -25 });
  assert.equal(Object.values(ending).reduce((sum, amount) => sum + amount, 0), 15);
});

test("formats date inputs using the device's local calendar date", () => {
  const localMidnight = new Date(2026, 11, 11, 0, 5, 0);
  assert.equal(localDateString(localMidnight), "2026-12-11");
});

test("legacy TSV parser strips a BOM and retains source row metadata", () => {
  const row = ["Sun, Jan 4", "Opening cash", "Wallet", 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 100, 100].join("\\t");
  const parsed = parseLegacyTSV("\\uFEFFSynthetic export\\nDate\\tDescription\\tPartition\\t1000\\t500\\t200\\t100\\t50\\t20\\t10\\t5\\t1\\tDigital\\tAmount\\tNet\\n" + row);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, "legacy-1");
  assert.equal(parsed[0].sourceRow, 3);
  assert.equal(parsed[0].sourceNetAmount, 100);
  assert.equal(parsed[0].entries[0].account, "Wallet");
});

test("rejects formula-version spreadsheet exports instead of silently importing formula rows", () => {
  const formulaExport = "Transaction Details\t\t\tDenominations\nDate\tDescription\tPartition\tAmount\nMon, Jan 1\tOpening balance\tWallet\t\"=ArrayFormula(LET(\n  row_sums, MMULT(N(D3:M), ({1000; 500; 200; 100; 50; 20; 10; 5; 1; 1}))\n))\"";
  assert.throws(() => parseLegacyTSV(formulaExport), /formula-version.*plaintext\/TSV export/i);
});

test("imports negative physical denomination counts as cash outflows", () => {
  const counts = [-1,0,0,0,0,0,0,0,0];
  const row = ["Mon, Jan 1", "Cash purchase", "Wallet", ...counts, 0, -1000, -1000].join("\t");
  const parsed = parseLegacyTSV(["Synthetic export", "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet", row].join("\n"));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].entries[0].counts[0], -1);
  assert.equal(entryAmount(parsed[0].entries[0]), -1000);
});

test("historical TSV import rejects fractional denomination counts", () => {
  const row = ["Mon, Jan 1", "Invalid cash count", "Wallet", 0.5,0,0,0,0,0,0,0,0,0,500,500].join("\t");
  const source = ["Synthetic export", "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet", row].join("\n");
  assert.throws(() => parseLegacyTSV(source), /whole numbers/);
});

test("historical TSV import rejects weighted cash totals outside safe integer precision", () => {
  const row = ["Mon, Jan 1", "Unsafe cash total", "Wallet", Number.MAX_SAFE_INTEGER,0,0,0,0,0,0,0,0,0,0,0].join("\t");
  const source = ["Synthetic export", "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet", row].join("\n");
  assert.throws(() => parseLegacyTSV(source), /safe integer range/);
});

test("partition composition separates physical denominations from digital balances", () => {
  const records = [
    { entries: [
      { account: "Cash envelope", counts: [0,0,0,0,2,1,0,0,0], digital: 12.5 },
      { account: "Cash envelope", counts: Array(9).fill(0), digital: -2.5 },
      { account: "Bank / savings", counts: Array(9).fill(0), digital: 250.25 }
    ] }
  ];
  const composition = getAccountComposition(records);
  assert.equal(composition["Cash envelope"].cash, 120);
  assert.equal(composition["Cash envelope"].digital, 10);
  assert.equal(composition["Cash envelope"].total, 130);
  assert.equal(composition["Cash envelope"].counts[4], 2);
  assert.equal(composition["Cash envelope"].counts[5], 1);
  assert.equal(composition["Bank / savings"].cash, 0);
  assert.equal(composition["Bank / savings"].digital, 250.25);
  assert.equal(composition["Bank / savings"].total, 250.25);
});

test("partition aggregation supports names that collide with Object prototype properties", () => {
  const zero = Array(9).fill(0);
  const records = [{ entries: [
    { account: "__proto__", counts: [0,0,0,0,1,0,0,0,0], digital: 10 },
    { account: "constructor", counts: zero, digital: 20 },
    { account: "toString", counts: [0,0,0,1,0,0,0,0,0], digital: 0 }
  ] }];
  const composition = getAccountComposition(records);
  assert.deepEqual(Object.keys(composition).sort(), ["__proto__", "constructor", "toString"]);
  assert.equal(composition["__proto__"].cash, 50);
  assert.equal(composition["__proto__"].digital, 10);
  assert.equal(composition["__proto__"].total, 60);
  assert.equal(composition.constructor.total, 20);
  assert.equal(composition.toString.total, 100);
  assert.equal(getTotalComposition(records).total, 180);
  assert.equal(Object.getPrototypeOf(composition), null);
  assert.equal(composition["__proto__"].counts[4], 1);
  assert.equal(getTotalComposition([]).total, 0);
});

test("guided digital transfers create equal and opposite movements", () => {
  const entries = buildDigitalTransfer("Everyday wallet", "Savings", "125.75");
  assert.equal(entries.length, 2);
  assert.equal(entries[0].account, "Everyday wallet");
  assert.equal(entries[1].counts.every(count => count === 0), true);
  assert.equal(entries[0].digital, -125.75);
  assert.equal(entries[1].account, "Savings");
  assert.equal(entries[1].digital, 125.75);
  assert.equal(entries[0].counts.length, 9);
  assert.equal(entries[1].counts.length, 9);
  assert.equal(entries[0].amount + entries[1].amount, 0);
  assert.equal(transactionNet({ entries }), 0);
});
test("guided digital transfers reject missing, identical, or invalid inputs", () => {
  assert.throws(() => buildDigitalTransfer("", "Savings", 10), /both/);
  assert.throws(() => buildDigitalTransfer("Wallet", "wallet", 10), /different/);
  assert.throws(() => buildDigitalTransfer("  Wallet ", "wallet  ", 10), /different/);
  assert.equal(buildDigitalTransfer("  Wallet  ", "  Savings ", 10)[0].account, "Wallet");
  assert.throws(() => buildDigitalTransfer("Wallet", "Savings", 0), /greater than zero/);
  assert.throws(() => buildDigitalTransfer("Wallet", "Savings", "not money"), /greater than zero/);
});

test("cash reconciliation compares denomination counts without changing ledger data", () => {
  const expected = [1,0,0,0,2,1,0,0,0];
  const counted = [1,0,0,0,1,1,0,0,0];
  const result = calculateCashReconciliation(expected, counted);
  assert.equal(result.expectedTotal, 1120);
  assert.equal(result.countedTotal, 1070);
  assert.equal(result.variance, -50);
  assert.deepEqual(result.differences, [0,0,0,0,-1,0,0,0,0]);
  assert.deepEqual(result.denominationDetails[4], { denomination: 50, expected: 2, counted: 1, difference: -1 });
});
test("cash reconciliation rejects incomplete and invalid physical counts", () => {
  assert.throws(() => calculateCashReconciliation([0], [0]), /all nine/);
  assert.throws(() => calculateCashReconciliation(Array(9).fill(0), [1,0,0,0,0,0,0,0,-0.5]), /non-negative whole/);
  assert.throws(() => calculateCashReconciliation(Array(9).fill(0), [-1,0,0,0,0,0,0,0,0]), /non-negative whole/);
  assert.throws(() => calculateCashReconciliation(Array(9).fill(0), [0,0,0,0,0,0,0,0,Number.MAX_SAFE_INTEGER + 1]), /non-negative whole/);
  assert.equal(calculateCashReconciliation(Array(9).fill(0), ["1",0,0,0,0,0,0,0,0]).countedTotal, 1000);
});

test("infers digital, cash, and mixed entry modes from existing movement data", () => {
  const zero = Array(9).fill(0);
  assert.equal(inferMovementMode({ counts: zero, digital: 42.25 }), "digital");
  assert.equal(inferMovementMode({ counts: [1, ...zero.slice(1)], digital: 0 }), "cash");
  assert.equal(inferMovementMode({ counts: [1, ...zero.slice(1)], digital: -0.25 }), "mixed");
  assert.equal(inferMovementMode({ counts: zero, digital: 0 }), "digital");
  assert.equal(inferMovementMode(null), "digital");
  assert.equal(inferMovementMode(undefined), "digital");
});

test("aggregate cash and digital composition equals the sum of all partition balances", () => {
  const records = [
    { entries: [
      { account: "Cash envelope", counts: [0,0,0,0,2,0,0,0,0], digital: 12.5 },
      { account: "Bank", counts: Array(9).fill(0), digital: 250.25 }
    ] },
    { entries: [
      { account: "Cash envelope", counts: [0,0,0,0,-1,0,0,0,0], digital: -2.5 },
      { account: "Vault", counts: [0,0,0,1,0,0,0,0,0], digital: 0 }
    ] }
  ];
  const aggregate = getTotalComposition(records);
  assert.equal(aggregate.cash, 150);
  assert.equal(aggregate.digital, 260.25);
  assert.equal(aggregate.total, 410.25);
  assert.equal(aggregate.cash + aggregate.digital, aggregate.total);
});

function readProjectFile(relativePath) {
  return fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");
}

test("static HTML ids are unique and JavaScript id references resolve", () => {
  const html = readProjectFile("index.html");
  const app = readProjectFile("js/app.js");
  const domain = readProjectFile("js/domain.js");
  const serviceWorker = readProjectFile("service-worker.js");
  assert.ok(html.indexOf('src="./js/domain.js"') < html.indexOf('src="./js/app.js"'), "generated domain script must load before the app");
  assert.ok(serviceWorker.includes('"./js/domain.js"'), "service worker must precache the generated domain script");
  assert.ok(domain.includes("calculateCashReconciliation"), "generated domain script must expose cash reconciliation");
  assert.ok(domain.includes("entryAmount") && domain.includes("transactionNet"), "generated domain script must expose movement and transaction totals");
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
  const idSet = new Set(ids);
  const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  const references = [
    ...[...app.matchAll(/\$\(\s*["']([^"']+)["']\s*\)/g)].map(match => match[1]),
    ...[...app.matchAll(/document\.getElementById\(\s*["']([^"']+)["']\s*\)/g)].map(match => match[1]),
    ...[...app.matchAll(/document\.querySelector(?:All)?\(\s*["']#([A-Za-z][\w-]*)/g)].map(match => match[1])
  ];
  const missing = [...new Set(references.filter(id => !idSet.has(id)))];
  assert.deepEqual(duplicates, [], "HTML must not contain duplicate IDs");
  assert.deepEqual(missing, [], "Every static JavaScript ID reference must resolve to an HTML element");
});

test("application shell does not load remote assets or fetch remote data", () => {
  const html = readProjectFile("index.html");
  const css = readProjectFile("css/app.css");
  const app = readProjectFile("js/app.js");
  assert.doesNotMatch(html, /<(?:script|link)\b[^>]*(?:src|href)\s*=\s*["']https?:\/\//i);
  assert.doesNotMatch(css, /@import\s+(?:url\()?["']?https?:\/\//i);
  assert.doesNotMatch(css, /url\(\s*["']?https?:\/\//i);
  assert.doesNotMatch(app, /\bfetch\s*\(\s*["']https?:\/\//i);
});

test("PWA manifest declares valid 192px and 512px raster icons that are precached", () => {
  const manifest = JSON.parse(readProjectFile("manifest.json"));
  const serviceWorker = readProjectFile("service-worker.js");
  assert.equal(manifest.id, "./");
  for (const size of [192, 512]) {
    const icon = manifest.icons.find(item => item.sizes === size + "x" + size && item.type === "image/png");
    assert.ok(icon, "manifest must declare a " + size + "px PNG icon");
    const file = fs.readFileSync(path.join(__dirname, "..", icon.src.replace(/^\.\//, "")));
    assert.deepEqual([...file.subarray(0, 8)], [137,80,78,71,13,10,26,10], "icon must be a PNG");
    assert.equal(file.readUInt32BE(16), size, "PNG width must match manifest");
    assert.equal(file.readUInt32BE(20), size, "PNG height must match manifest");
    assert.ok(serviceWorker.includes('"' + icon.src + '"'), "service worker must precache each install icon");
  }
});

test("responsive breakpoints remain present in the application stylesheet", () => {
  const css = readProjectFile("css/app.css");
  assert.match(css, /@media\s*\(max-width:\s*380px\)/);
  assert.match(css, /@media\s*\(min-width:\s*760px\)/);
  assert.match(css, /@media\s*\(min-width:\s*1000px\)/);
});

test("recent description suggestions are newest-first, case-insensitively unique, and capped", () => {
  const records = [
    { description: "Coffee" },
    { description: "Rent" },
    { description: "coffee" },
    { description: "  " },
    { description: "Taxi" },
    { description: "Groceries" },
    { description: "Water" },
    { description: "Fuel" },
    { description: "Medicine" },
    { description: "Internet" },
    { description: "Parking" }
  ];
  assert.deepEqual(getRecentDescriptions(records), [
    "Parking", "Internet", "Medicine", "Fuel", "Water", "Groceries", "Taxi", "coffee"
  ]);
  assert.deepEqual(getRecentDescriptions(records, 2), ["Parking", "Internet"]);
  assert.deepEqual(getRecentDescriptions(records, 0), []);
  assert.deepEqual(getRecentDescriptions([{ description: "" }, { description: "  " }]), []);
});

test("TypeScript date normalization handles leap days, weekdays, and impossible dates", () => {
  assert.equal(transactionDateKey("2024-02-29"), "2024-02-29");
  assert.equal(transactionDateKey("Thu, Feb 29, 2024"), "2024-02-29");
  assert.equal(transactionDateKey("2023-02-29"), "");
  assert.equal(transactionDateKey("2026-04-31"), "");
  assert.equal(transactionDateKey("Wed, Feb 29, 2023"), "");
  assert.equal(transactionDateKey("2026-1-04"), "");
});

test("ledger ordering preserves imported source order and never mutates the input", () => {
  const records = [
    { id: "local-late", imported: false, createdAt: "2026-12-02T00:00:00Z" },
    { id: "import-2", imported: true, sourceRow: 2 },
    { id: "local-early", imported: false, createdAt: "2026-12-01T00:00:00Z" },
    { id: "import-1", imported: true, sourceRow: 1 }
  ];
  const original = structuredClone(records);
  assert.deepEqual(sortTransactions(records).map(record => record.id), ["import-1", "import-2", "local-early", "local-late"]);
  assert.deepEqual(records, original);
});

test("ledger ordering keeps stable ties and tolerates absent or invalid timestamps", () => {
  const records = [
    { id: "first", imported: false, createdAt: "invalid" },
    { id: "second", imported: false, createdAt: "invalid" },
    { id: "third", imported: false }
  ];
  assert.deepEqual(sortTransactions(records).map(record => record.id), ["first", "second", "third"]);
});

test("normalizes yearless imported dates to 2026 without changing their stored labels", () => {
  assert.equal(transactionDateKey("Sun, Jan 4"), "2026-01-04");
  assert.equal(transactionDateKey("Jan 4"), "2026-01-04");
  assert.equal(transactionDateKey("Fri, Jan 1, 2027"), "2027-01-01");
  assert.equal(transactionDateKey("2026-12-11"), "2026-12-11");
  assert.equal(transactionDateKey("Date not recorded"), "");
  assert.equal(transactionDateKey("Feb 29"), "");
});
test("date ranges include both endpoints and reject unknown dates only when filtering", () => {
  assert.equal(matchesDateRange("Sun, Jan 4", "2026-01-04", "2026-01-04"), true);
  assert.equal(matchesDateRange("2026-01-03", "2026-01-03", "2026-01-04"), true);
  assert.equal(matchesDateRange("2026-01-05", "2026-01-03", "2026-01-04"), false);
  assert.equal(matchesDateRange("Date not recorded", "2026-01-01", ""), false);
  assert.equal(matchesDateRange("Date not recorded"), true);
});

test("merged-cell TSV rows preserve horizontal account fallback and vertical description carry-forward", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sat, Mar 14", "Unassigned asset", "", [0,0,0,1,0,0,0,0,0]),
    row("Mon, Mar 16", "Unassigned asset", "", [0,0,0,-1,0,0,0,0,0])
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 2);
  assert.equal(records[0].entries[0].account, "Unassigned asset");
  assert.equal(entryAmount(records[0].entries[0]), 100);
  assert.equal(entryAmount(records[1].entries[0]), -100);
  const composition = getAccountComposition(records);
  assert.equal(composition["Unassigned asset"].total, 0);
  assert.equal(composition["Unassigned asset"].cash, 0);
});

test("merged description cells carry forward across multiple partition movements", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sat, Mar 14", "Merged description", "Wallet", [0,0,0,-1,0,0,0,0,0]),
    row("", "", "Vault", [0,0,0,1,0,0,0,0,0])
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 1);
  assert.equal(records[0].description, "Merged description");
  assert.deepEqual(records[0].entries.map(entry => entry.account), ["Wallet", "Vault"]);
  assert.deepEqual(records[0].entries.map(entryAmount), [-100, 100]);
});

test("retains movement values when vertically merged description and partition cells are both blank", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sun, Jan 4", "Merged asset movement", "Wallet", [0,0,0,1,0,0,0,0,0]),
    row("", "", "", [0,0,0,0,1,0,0,0,0]),
    row("", "", "", Array(9).fill(0))
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].entries.map(entry => entry.account), ["Wallet", "Merged asset movement"]);
  assert.deepEqual(records[0].entries.map(entryAmount), [100, 50]);
  assert.equal(transactionNet(records[0]), 150);
});

  assert.equal(transactionDateKey("Sun, Jan 4"), "2026-01-04");
  assert.equal(transactionDateKey("Jan 4"), "2026-01-04");
  assert.equal(transactionDateKey("Fri, Jan 1, 2027"), "2027-01-01");
  assert.equal(transactionDateKey("2026-12-11"), "2026-12-11");
  assert.equal(transactionDateKey("Date not recorded"), "");
  assert.equal(transactionDateKey("Feb 29"), "");
});
test("date ranges include both endpoints and reject unknown dates only when filtering", () => {
  assert.equal(matchesDateRange("Sun, Jan 4", "2026-01-04", "2026-01-04"), true);
  assert.equal(matchesDateRange("2026-01-03", "2026-01-03", "2026-01-04"), true);
  assert.equal(matchesDateRange("2026-01-05", "2026-01-03", "2026-01-04"), false);
  assert.equal(matchesDateRange("Date not recorded", "2026-01-01", ""), false);
  assert.equal(matchesDateRange("Date not recorded"), true);
});

test("merged-cell TSV rows preserve horizontal account fallback and vertical description carry-forward", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sat, Mar 14", "Unassigned asset", "", [0,0,0,1,0,0,0,0,0]),
    row("Mon, Mar 16", "Unassigned asset", "", [0,0,0,-1,0,0,0,0,0])
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 2);
  assert.equal(records[0].entries[0].account, "Unassigned asset");
  assert.equal(entryAmount(records[0].entries[0]), 100);
  assert.equal(entryAmount(records[1].entries[0]), -100);
  const composition = getAccountComposition(records);
  assert.equal(composition["Unassigned asset"].total, 0);
  assert.equal(composition["Unassigned asset"].cash, 0);
});

test("merged description cells carry forward across multiple partition movements", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sat, Mar 14", "Merged description", "Wallet", [0,0,0,-1,0,0,0,0,0]),
    row("", "", "Vault", [0,0,0,1,0,0,0,0,0])
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 1);
  assert.equal(records[0].description, "Merged description");
  assert.deepEqual(records[0].entries.map(entry => entry.account), ["Wallet", "Vault"]);
  assert.deepEqual(records[0].entries.map(entryAmount), [-100, 100]);
});

test("retains movement values when vertically merged description and partition cells are both blank", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sun, Jan 4", "Merged asset movement", "Wallet", [0,0,0,1,0,0,0,0,0]),
    row("", "", "", [0,0,0,0,1,0,0,0,0]),
    row("", "", "", Array(9).fill(0))
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].entries.map(entry => entry.account), ["Wallet", "Merged asset movement"]);
  assert.deepEqual(records[0].entries.map(entryAmount), [100, 50]);
  assert.equal(transactionNet(records[0]), 150);
});

  const formulaExport = "Transaction Details\t\t\tDenominations\nDate\tDescription\tPartition\tAmount\nMon, Jan 1\tOpening balance\tWallet\t\"=ArrayFormula(LET(\n  row_sums, MMULT(N(D3:M), ({1000; 500; 200; 100; 50; 20; 10; 5; 1; 1}))\n))\"";
  assert.throws(() => parseLegacyTSV(formulaExport), /formula-version.*plaintext\/TSV export/i);
});

test("imports negative physical denomination counts as cash outflows", () => {
  const counts = [-1,0,0,0,0,0,0,0,0];
  const row = ["Mon, Jan 1", "Cash purchase", "Wallet", ...counts, 0, -1000, -1000].join("\t");
  const parsed = parseLegacyTSV(["Synthetic export", "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet", row].join("\n"));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].entries[0].counts[0], -1);
  assert.equal(entryAmount(parsed[0].entries[0]), -1000);
});

test("historical TSV import rejects fractional denomination counts", () => {
  const row = ["Mon, Jan 1", "Invalid cash count", "Wallet", 0.5,0,0,0,0,0,0,0,0,0,500,500].join("\t");
  const source = ["Synthetic export", "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet", row].join("\n");
  assert.throws(() => parseLegacyTSV(source), /whole numbers/);
});

test("historical TSV import rejects weighted cash totals outside safe integer precision", () => {
  const row = ["Mon, Jan 1", "Unsafe cash total", "Wallet", Number.MAX_SAFE_INTEGER,0,0,0,0,0,0,0,0,0,0,0].join("\t");
  const source = ["Synthetic export", "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet", row].join("\n");
  assert.throws(() => parseLegacyTSV(source), /safe integer range/);
});

test("partition composition separates physical denominations from digital balances", () => {
  const records = [
    { entries: [
      { account: "Cash envelope", counts: [0,0,0,0,2,1,0,0,0], digital: 12.5 },
      { account: "Cash envelope", counts: Array(9).fill(0), digital: -2.5 },
      { account: "Bank / savings", counts: Array(9).fill(0), digital: 250.25 }
    ] }
  ];
  const composition = getAccountComposition(records);
  assert.equal(composition["Cash envelope"].cash, 120);
  assert.equal(composition["Cash envelope"].digital, 10);
  assert.equal(composition["Cash envelope"].total, 130);
  assert.equal(composition["Cash envelope"].counts[4], 2);
  assert.equal(composition["Cash envelope"].counts[5], 1);
  assert.equal(composition["Bank / savings"].cash, 0);
  assert.equal(composition["Bank / savings"].digital, 250.25);
  assert.equal(composition["Bank / savings"].total, 250.25);
});

test("partition aggregation supports names that collide with Object prototype properties", () => {
  const zero = Array(9).fill(0);
  const records = [{ entries: [
    { account: "__proto__", counts: [0,0,0,0,1,0,0,0,0], digital: 10 },
    { account: "constructor", counts: zero, digital: 20 },
    { account: "toString", counts: [0,0,0,1,0,0,0,0,0], digital: 0 }
  ] }];
  const composition = getAccountComposition(records);
  assert.deepEqual(Object.keys(composition).sort(), ["__proto__", "constructor", "toString"]);
  assert.equal(composition["__proto__"].cash, 50);
  assert.equal(composition["__proto__"].digital, 10);
  assert.equal(composition["__proto__"].total, 60);
  assert.equal(composition.constructor.total, 20);
  assert.equal(composition.toString.total, 100);
  assert.equal(getTotalComposition(records).total, 180);
  assert.equal(Object.getPrototypeOf(composition), null);
  assert.equal(composition["__proto__"].counts[4], 1);
  assert.equal(getTotalComposition([]).total, 0);
});

test("guided digital transfers create equal and opposite movements", () => {
  const entries = buildDigitalTransfer("Everyday wallet", "Savings", "125.75");
  assert.equal(entries.length, 2);
  assert.equal(entries[0].account, "Everyday wallet");
  assert.equal(entries[1].counts.every(count => count === 0), true);
  assert.equal(entries[0].digital, -125.75);
  assert.equal(entries[1].account, "Savings");
  assert.equal(entries[1].digital, 125.75);
  assert.equal(entries[0].counts.length, 9);
  assert.equal(entries[1].counts.length, 9);
  assert.equal(entries[0].amount + entries[1].amount, 0);
  assert.equal(transactionNet({ entries }), 0);
});
test("guided digital transfers reject missing, identical, or invalid inputs", () => {
  assert.throws(() => buildDigitalTransfer("", "Savings", 10), /both/);
  assert.throws(() => buildDigitalTransfer("Wallet", "wallet", 10), /different/);
  assert.throws(() => buildDigitalTransfer("  Wallet ", "wallet  ", 10), /different/);
  assert.equal(buildDigitalTransfer("  Wallet  ", "  Savings ", 10)[0].account, "Wallet");
  assert.throws(() => buildDigitalTransfer("Wallet", "Savings", 0), /greater than zero/);
  assert.throws(() => buildDigitalTransfer("Wallet", "Savings", "not money"), /greater than zero/);
});

test("cash reconciliation compares denomination counts without changing ledger data", () => {
  const expected = [1,0,0,0,2,1,0,0,0];
  const counted = [1,0,0,0,1,1,0,0,0];
  const result = calculateCashReconciliation(expected, counted);
  assert.equal(result.expectedTotal, 1120);
  assert.equal(result.countedTotal, 1070);
  assert.equal(result.variance, -50);
  assert.deepEqual(result.differences, [0,0,0,0,-1,0,0,0,0]);
  assert.deepEqual(result.denominationDetails[4], { denomination: 50, expected: 2, counted: 1, difference: -1 });
});
test("cash reconciliation rejects incomplete and invalid physical counts", () => {
  assert.throws(() => calculateCashReconciliation([0], [0]), /all nine/);
  assert.throws(() => calculateCashReconciliation(Array(9).fill(0), [1,0,0,0,0,0,0,0,-0.5]), /non-negative whole/);
  assert.throws(() => calculateCashReconciliation(Array(9).fill(0), [-1,0,0,0,0,0,0,0,0]), /non-negative whole/);
  assert.throws(() => calculateCashReconciliation(Array(9).fill(0), [0,0,0,0,0,0,0,0,Number.MAX_SAFE_INTEGER + 1]), /non-negative whole/);
  assert.equal(calculateCashReconciliation(Array(9).fill(0), ["1",0,0,0,0,0,0,0,0]).countedTotal, 1000);
});

test("infers digital, cash, and mixed entry modes from existing movement data", () => {
  const zero = Array(9).fill(0);
  assert.equal(inferMovementMode({ counts: zero, digital: 42.25 }), "digital");
  assert.equal(inferMovementMode({ counts: [1, ...zero.slice(1)], digital: 0 }), "cash");
  assert.equal(inferMovementMode({ counts: [1, ...zero.slice(1)], digital: -0.25 }), "mixed");
  assert.equal(inferMovementMode({ counts: zero, digital: 0 }), "digital");
  assert.equal(inferMovementMode(null), "digital");
  assert.equal(inferMovementMode(undefined), "digital");
});

test("aggregate cash and digital composition equals the sum of all partition balances", () => {
  const records = [
    { entries: [
      { account: "Cash envelope", counts: [0,0,0,0,2,0,0,0,0], digital: 12.5 },
      { account: "Bank", counts: Array(9).fill(0), digital: 250.25 }
    ] },
    { entries: [
      { account: "Cash envelope", counts: [0,0,0,0,-1,0,0,0,0], digital: -2.5 },
      { account: "Vault", counts: [0,0,0,1,0,0,0,0,0], digital: 0 }
    ] }
  ];
  const aggregate = getTotalComposition(records);
  assert.equal(aggregate.cash, 150);
  assert.equal(aggregate.digital, 260.25);
  assert.equal(aggregate.total, 410.25);
  assert.equal(aggregate.cash + aggregate.digital, aggregate.total);
});

function readProjectFile(relativePath) {
  return fs.readFileSync(path.join(__dirname, "..", relativePath), "utf8");
}

test("static HTML ids are unique and JavaScript id references resolve", () => {
  const html = readProjectFile("index.html");
  const app = readProjectFile("js/app.js");
  const domain = readProjectFile("js/domain.js");
  const serviceWorker = readProjectFile("service-worker.js");
  assert.ok(html.indexOf('src="./js/domain.js"') < html.indexOf('src="./js/app.js"'), "generated domain script must load before the app");
  assert.ok(serviceWorker.includes('"./js/domain.js"'), "service worker must precache the generated domain script");
  assert.ok(domain.includes("calculateCashReconciliation"), "generated domain script must expose cash reconciliation");
  assert.ok(domain.includes("entryAmount") && domain.includes("transactionNet"), "generated domain script must expose movement and transaction totals");
  const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match => match[1]);
  const idSet = new Set(ids);
  const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  const references = [
    ...[...app.matchAll(/\$\(\s*["']([^"']+)["']\s*\)/g)].map(match => match[1]),
    ...[...app.matchAll(/document\.getElementById\(\s*["']([^"']+)["']\s*\)/g)].map(match => match[1]),
    ...[...app.matchAll(/document\.querySelector(?:All)?\(\s*["']#([A-Za-z][\w-]*)/g)].map(match => match[1])
  ];
  const missing = [...new Set(references.filter(id => !idSet.has(id)))];
  assert.deepEqual(duplicates, [], "HTML must not contain duplicate IDs");
  assert.deepEqual(missing, [], "Every static JavaScript ID reference must resolve to an HTML element");
});

test("application shell does not load remote assets or fetch remote data", () => {
  const html = readProjectFile("index.html");
  const css = readProjectFile("css/app.css");
  const app = readProjectFile("js/app.js");
  assert.doesNotMatch(html, /<(?:script|link)\b[^>]*(?:src|href)\s*=\s*["']https?:\/\//i);
  assert.doesNotMatch(css, /@import\s+(?:url\()?["']?https?:\/\//i);
  assert.doesNotMatch(css, /url\(\s*["']?https?:\/\//i);
  assert.doesNotMatch(app, /\bfetch\s*\(\s*["']https?:\/\//i);
});

test("PWA manifest declares valid 192px and 512px raster icons that are precached", () => {
  const manifest = JSON.parse(readProjectFile("manifest.json"));
  const serviceWorker = readProjectFile("service-worker.js");
  assert.equal(manifest.id, "./");
  for (const size of [192, 512]) {
    const icon = manifest.icons.find(item => item.sizes === size + "x" + size && item.type === "image/png");
    assert.ok(icon, "manifest must declare a " + size + "px PNG icon");
    const file = fs.readFileSync(path.join(__dirname, "..", icon.src.replace(/^\.\//, "")));
    assert.deepEqual([...file.subarray(0, 8)], [137,80,78,71,13,10,26,10], "icon must be a PNG");
    assert.equal(file.readUInt32BE(16), size, "PNG width must match manifest");
    assert.equal(file.readUInt32BE(20), size, "PNG height must match manifest");
    assert.ok(serviceWorker.includes('"' + icon.src + '"'), "service worker must precache each install icon");
  }
});

test("responsive breakpoints remain present in the application stylesheet", () => {
  const css = readProjectFile("css/app.css");
  assert.match(css, /@media\s*\(max-width:\s*380px\)/);
  assert.match(css, /@media\s*\(min-width:\s*760px\)/);
  assert.match(css, /@media\s*\(min-width:\s*1000px\)/);
});

test("recent description suggestions are newest-first, case-insensitively unique, and capped", () => {
  const records = [
    { description: "Coffee" },
    { description: "Rent" },
    { description: "coffee" },
    { description: "  " },
    { description: "Taxi" },
    { description: "Groceries" },
    { description: "Water" },
    { description: "Fuel" },
    { description: "Medicine" },
    { description: "Internet" },
    { description: "Parking" }
  ];
  assert.deepEqual(getRecentDescriptions(records), [
    "Parking", "Internet", "Medicine", "Fuel", "Water", "Groceries", "Taxi", "coffee"
  ]);
  assert.deepEqual(getRecentDescriptions(records, 2), ["Parking", "Internet"]);
  assert.deepEqual(getRecentDescriptions(records, 0), []);
  assert.deepEqual(getRecentDescriptions([{ description: "" }, { description: "  " }]), []);
});

test("TypeScript date normalization handles leap days, weekdays, and impossible dates", () => {
  assert.equal(transactionDateKey("2024-02-29"), "2024-02-29");
  assert.equal(transactionDateKey("Thu, Feb 29, 2024"), "2024-02-29");
  assert.equal(transactionDateKey("2023-02-29"), "");
  assert.equal(transactionDateKey("2026-04-31"), "");
  assert.equal(transactionDateKey("Wed, Feb 29, 2023"), "");
  assert.equal(transactionDateKey("2026-1-04"), "");
});

test("ledger ordering preserves imported source order and never mutates the input", () => {
  const records = [
    { id: "local-late", imported: false, createdAt: "2026-12-02T00:00:00Z" },
    { id: "import-2", imported: true, sourceRow: 2 },
    { id: "local-early", imported: false, createdAt: "2026-12-01T00:00:00Z" },
    { id: "import-1", imported: true, sourceRow: 1 }
  ];
  const original = structuredClone(records);
  assert.deepEqual(sortTransactions(records).map(record => record.id), ["import-1", "import-2", "local-early", "local-late"]);
  assert.deepEqual(records, original);
});

test("ledger ordering keeps stable ties and tolerates absent or invalid timestamps", () => {
  const records = [
    { id: "first", imported: false, createdAt: "invalid" },
    { id: "second", imported: false, createdAt: "invalid" },
    { id: "third", imported: false }
  ];
  assert.deepEqual(sortTransactions(records).map(record => record.id), ["first", "second", "third"]);
});

test("normalizes yearless imported dates to 2026 without changing their stored labels", () => {
  assert.equal(transactionDateKey("Sun, Jan 4"), "2026-01-04");
  assert.equal(transactionDateKey("Jan 4"), "2026-01-04");
  assert.equal(transactionDateKey("Fri, Jan 1, 2027"), "2027-01-01");
  assert.equal(transactionDateKey("2026-12-11"), "2026-12-11");
  assert.equal(transactionDateKey("Date not recorded"), "");
  assert.equal(transactionDateKey("Feb 29"), "");
});
test("date ranges include both endpoints and reject unknown dates only when filtering", () => {
  assert.equal(matchesDateRange("Sun, Jan 4", "2026-01-04", "2026-01-04"), true);
  assert.equal(matchesDateRange("2026-01-03", "2026-01-03", "2026-01-04"), true);
  assert.equal(matchesDateRange("2026-01-05", "2026-01-03", "2026-01-04"), false);
  assert.equal(matchesDateRange("Date not recorded", "2026-01-01", ""), false);
  assert.equal(matchesDateRange("Date not recorded"), true);
});

test("merged-cell TSV rows preserve horizontal account fallback and vertical description carry-forward", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sat, Mar 14", "Unassigned asset", "", [0,0,0,1,0,0,0,0,0]),
    row("Mon, Mar 16", "Unassigned asset", "", [0,0,0,-1,0,0,0,0,0])
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 2);
  assert.equal(records[0].entries[0].account, "Unassigned asset");
  assert.equal(entryAmount(records[0].entries[0]), 100);
  assert.equal(entryAmount(records[1].entries[0]), -100);
  const composition = getAccountComposition(records);
  assert.equal(composition["Unassigned asset"].total, 0);
  assert.equal(composition["Unassigned asset"].cash, 0);
});

test("merged description cells carry forward across multiple partition movements", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sat, Mar 14", "Merged description", "Wallet", [0,0,0,-1,0,0,0,0,0]),
    row("", "", "Vault", [0,0,0,1,0,0,0,0,0])
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 1);
  assert.equal(records[0].description, "Merged description");
  assert.deepEqual(records[0].entries.map(entry => entry.account), ["Wallet", "Vault"]);
  assert.deepEqual(records[0].entries.map(entryAmount), [-100, 100]);
});

test("retains movement values when vertically merged description and partition cells are both blank", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sun, Jan 4", "Merged asset movement", "Wallet", [0,0,0,1,0,0,0,0,0]),
    row("", "", "", [0,0,0,0,1,0,0,0,0]),
    row("", "", "", Array(9).fill(0))
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].entries.map(entry => entry.account), ["Wallet", "Merged asset movement"]);
  assert.deepEqual(records[0].entries.map(entryAmount), [100, 50]);
  assert.equal(transactionNet(records[0]), 150);
});

  assert.equal(transactionDateKey("Sun, Jan 4"), "2026-01-04");
  assert.equal(transactionDateKey("Jan 4"), "2026-01-04");
  assert.equal(transactionDateKey("Fri, Jan 1, 2027"), "2027-01-01");
  assert.equal(transactionDateKey("2026-12-11"), "2026-12-11");
  assert.equal(transactionDateKey("Date not recorded"), "");
  assert.equal(transactionDateKey("Feb 29"), "");
});
test("date ranges include both endpoints and reject unknown dates only when filtering", () => {
  assert.equal(matchesDateRange("Sun, Jan 4", "2026-01-04", "2026-01-04"), true);
  assert.equal(matchesDateRange("2026-01-03", "2026-01-03", "2026-01-04"), true);
  assert.equal(matchesDateRange("2026-01-05", "2026-01-03", "2026-01-04"), false);
  assert.equal(matchesDateRange("Date not recorded", "2026-01-01", ""), false);
  assert.equal(matchesDateRange("Date not recorded"), true);
});

test("merged-cell TSV rows preserve horizontal account fallback and vertical description carry-forward", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sat, Mar 14", "Unassigned asset", "", [0,0,0,1,0,0,0,0,0]),
    row("Mon, Mar 16", "Unassigned asset", "", [0,0,0,-1,0,0,0,0,0])
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 2);
  assert.equal(records[0].entries[0].account, "Unassigned asset");
  assert.equal(entryAmount(records[0].entries[0]), 100);
  assert.equal(entryAmount(records[1].entries[0]), -100);
  const composition = getAccountComposition(records);
  assert.equal(composition["Unassigned asset"].total, 0);
  assert.equal(composition["Unassigned asset"].cash, 0);
});

test("merged description cells carry forward across multiple partition movements", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sat, Mar 14", "Merged description", "Wallet", [0,0,0,-1,0,0,0,0,0]),
    row("", "", "Vault", [0,0,0,1,0,0,0,0,0])
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 1);
  assert.equal(records[0].description, "Merged description");
  assert.deepEqual(records[0].entries.map(entry => entry.account), ["Wallet", "Vault"]);
  assert.deepEqual(records[0].entries.map(entryAmount), [-100, 100]);
});

test("retains movement values when vertically merged description and partition cells are both blank", () => {
  const row = (date, description, partition, counts) =>
    [date, description, partition, ...counts, 0, "", ""].join("\t");
  const source = [
    "Synthetic Wallet Money Tracker export",
    "Date\tDescription\tPartition\t1000\t500\t200\t100\t50\t20\t10\t5\t1\tDigital\tAmount\tNet",
    row("Sun, Jan 4", "Merged asset movement", "Wallet", [0,0,0,1,0,0,0,0,0]),
    row("", "", "", [0,0,0,0,1,0,0,0,0]),
    row("", "", "", Array(9).fill(0))
  ].join("\n");
  const records = parseLegacyTSV(source);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].entries.map(entry => entry.account), ["Wallet", "Merged asset movement"]);
  assert.deepEqual(records[0].entries.map(entryAmount), [100, 50]);
  assert.equal(transactionNet(records[0]), 150);
});
