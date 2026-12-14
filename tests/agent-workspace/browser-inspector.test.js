"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { validateScenario, MAX_ACTIONS, MAX_TOTAL_MS, MAX_EVIDENCE_BYTES } = require("../../scripts/agent-workspace/browser-inspector");

const valid = {
  schemaVersion: 1,
  name: "wallet-dashboard-smoke",
  viewport: { width: 390, height: 844 },
  actions: [
    { type: "navigate", path: "/" },
    { type: "waitFor", selector: "#dashboardScreen h1" },
    { type: "assertText", selector: "#dashboardScreen h1", text: "Your money" },
    { type: "screenshot", name: "wallet-dashboard" }
  ]
};

test("accepts the checked-in bounded dashboard scenario", () => {
  assert.deepEqual(validateScenario(valid), valid);
  assert.equal(MAX_ACTIONS, 25);
  assert.equal(MAX_TOTAL_MS, 120000);
  assert.equal(MAX_EVIDENCE_BYTES, 15 * 1024 * 1024);
});

test("rejects unknown top-level and action fields instead of executing arbitrary payloads", () => {
  assert.throws(() => validateScenario({ ...valid, command: "whoami" }));
  assert.throws(() => validateScenario({ ...valid, actions: [{ type: "evaluate", code: "alert(1)" }] }));
  assert.throws(() => validateScenario({ ...valid, actions: [{ type: "click", selector: "#x", javascript: "bad" }] }));
});

test("rejects external, protocol-relative, query, fragment, and traversal navigation", () => {
  for (const path of ["https://example.com", "//example.com", "/?token=secret", "/#private", "/../AGENTS.md", "/%2e%2e/AGENTS.md", "/\\\\evil"]) {
    assert.throws(() => validateScenario({ ...valid, actions: [{ type: "navigate", path }] }), path);
  }
});

test("bounds viewport, action count, action timeout, selectors, and screenshot names", () => {
  assert.throws(() => validateScenario({ ...valid, viewport: { width: 200, height: 844 } }));
  assert.throws(() => validateScenario({ ...valid, actions: Array(MAX_ACTIONS + 1).fill({ type: "waitFor", selector: "#x" }) }));
  assert.throws(() => validateScenario({ ...valid, actions: [{ type: "waitFor", selector: "#x", timeoutMs: 10001 }] }));
  assert.throws(() => validateScenario({ ...valid, actions: [{ type: "waitFor", selector: "x".repeat(257) }] }));
  assert.throws(() => validateScenario({ ...valid, actions: [{ type: "screenshot", name: "../escape" }] }));
});

test("rejects malformed text, selectors, and unsupported keyboard keys", () => {
  for (const action of [
    { type: "fill", selector: "#description", value: 42 },
    { type: "assertText", selector: "#heading", text: null },
    { type: "press", selector: "#input", key: "Control+Alt+Delete;evil" },
    { type: "click", selector: "x\nbody" }
  ]) assert.throws(() => validateScenario({ ...valid, actions: [action] }));
});

test("limits screenshot count", () => {
  assert.throws(() => validateScenario({
    ...valid,
    actions: Array(6).fill(null).map((_, index) => ({ type: "screenshot", name: "shot-" + index }))
  }));
});

test("rejects malformed percent encoding in local navigation paths",()=>{
 assert.throws(()=>validateScenario({...valid,actions:[{type:"navigate",path:"/%E0%A4%A"}]}),/percent encoding/);
});
