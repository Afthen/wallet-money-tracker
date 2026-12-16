const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("the app uses a single self-contained Octicons sprite for interface controls", () => {
  const html = read("index.html");
  const view = read("src/view.ts");
  const app = read("js/app.js");
  const symbols = new Set([...html.matchAll(/<symbol id="([^"]+)"/g)].map(match => match[1]));
  const references = [...(html + view + app).matchAll(/href="#([a-z0-9-]+)"/g)].map(match => match[1]);
  assert.ok(symbols.size >= 12, "the shared Octicons sprite should contain the interface icon set");
  assert.ok(references.length >= 10, "navigation and movement controls should use sprite references");
  for (const reference of references) assert.ok(symbols.has(reference), "missing Octicon symbol: " + reference);
  assert.doesNotMatch(html, /[⌕⇄←⌂▤◫↗↘‹›＋]/, "navigation and date controls must not use Unicode pictograms");
  assert.match(read("icons/OCTICONS-LICENSE.md"), /MIT License/);
});

test("dark appearance is genuinely ink-black and typography remains compact", () => {
  const css = read("css/app.css");
  const html = read("index.html");
  assert.match(css, /--paper:#000/);
  assert.match(css, /--card:#080a0e/);
  assert.match(css, /--surface-soft:#101319/);
  assert.match(css, /font:700 22px var\(--font-body\)/);
  assert.match(css, /font-size:12px/);
  assert.match(html, /id="themePreference"/);
  assert.match(html, /value="dark"/);
});

test("date entry and transfer affordances stay neutral and accessible", () => {
  const html = read("index.html");
  assert.match(html, /class="date-input-wrap"/);
  assert.match(html, /id="dateInput" type="date" required/);
  assert.match(html, /id="editDate" type="date" required/);
  assert.match(html, /id="guidedTransferButton"[^>]*>Transfer</);
  assert.match(html, /Move value between two partitions/);
  assert.doesNotMatch(html, /Set up a digital transfer|Move money between two digital partitions/);
});

test("entry movements are responsive columns and home activity remains compact", () => {
  const css = read("css/app.css");
  const app = read("js/app.js");
  const view = read("src/view.ts");
  assert.match(css, /#movementRows\{display:grid/);
  assert.match(css, /@media\(min-width:680px\)\{#movementRows\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}\}/);
  assert.match(app, /const showAllColumns = containerId === "movementRows"/);
  assert.match(view, /const breakdown = actions \?/);
  assert.match(view, /formatTransactionDate\(item\.date, true\)/);
});

test("service worker source and generated runtime advance together", () => {
  assert.match(read("src/service-worker.ts"), /wallet-money-tracker-v56/);
  assert.match(read("service-worker.js"), /wallet-money-tracker-v56/);
});
