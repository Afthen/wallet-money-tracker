const test = require("node:test");
const assert = require("node:assert/strict");
const baseline = require("./fixtures/ux/baseline.json");

test("UX baseline captures eight completed synthetic wallet workflows", () => {
  assert.equal(baseline.schemaVersion, 1);
  assert.equal(baseline.tasks.length, 8);
  assert.equal(new Set(baseline.tasks.map(task => task.name)).size, 8);
  for (const task of baseline.tasks) {
    assert.equal(task.completed, true, task.name);
    assert.ok(Number.isInteger(task.taps) && task.taps >= 0, task.name);
    assert.ok(Number.isInteger(task.confirmations) && task.confirmations >= 0, task.name);
    assert.ok(Number.isInteger(task.screenTransitions) && task.screenTransitions >= 0, task.name);
    assert.equal(task.errors, 0, task.name);
  }
});

test("baseline identifies the guided-transfer interaction overhead", () => {
  const task = baseline.tasks.find(item => item.name === baseline.target.task);
  assert.ok(task);
  assert.equal(task.taps, baseline.target.baselineTaps);
  assert.equal(task.confirmations, baseline.target.baselineConfirmations);
  assert.ok(baseline.target.minimumTapReduction >= 2);
  assert.equal(baseline.target.maximumConfirmations, 0);
  assert.match(baseline.methodology.timing, /not human task time/i);
});
