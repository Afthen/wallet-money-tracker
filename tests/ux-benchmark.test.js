const test = require("node:test");
const assert = require("node:assert/strict");
const baseline = require("./fixtures/ux/baseline.json");
const transferBaseline = require("./fixtures/ux/transfer-baseline.json");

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

test("transfer comparison records the exact-main guided baseline and targets generic partition movements", () => {
  assert.equal(transferBaseline.schemaVersion, 1);
  assert.equal(transferBaseline.source.commitSha, "2cd37f5762affcc941ae86a81cba5d5aff8464b1d3741c5b2284383381d274fd");
  assert.equal(transferBaseline.source.workflowRun, 50600789902);
  assert.equal(transferBaseline.before.name, "create-digital-transfer");
  assert.equal(transferBaseline.before.taps, 6);
  assert.equal(transferBaseline.before.confirmations, 0);
  assert.equal(transferBaseline.target.task, "create-multi-partition-transfer");
  assert.equal(transferBaseline.target.maximumConfirmations, 0);
});
