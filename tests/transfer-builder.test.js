"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const domain = require("../js/domain.js");
const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];

test("cash transfer produces balanced denomination movements independent of partition type", () => {
  const [source, destination] = domain.buildTransfer("Everyday wallet", "Savings", "125", "cash", denominations);
  assert.equal(source.amount, -125);
  assert.equal(destination.amount, 125);
  assert.equal(source.digital, 0);
  assert.equal(destination.digital, 0);
  assert.deepEqual(source.counts, [0, 0, 0, -1, 0, -1, 0, -1, 0]);
  assert.deepEqual(destination.counts, [0, 0, 0, 1, 0, 1, 0, 1, 0]);
  const net = source.counts.reduce((sum, count, index) => sum + count * denominations[index], source.digital)
    + destination.counts.reduce((sum, count, index) => sum + count * denominations[index], destination.digital);
  assert.equal(net, 0);
});

test("digital transfer preserves cent precision and zero cash denominations", () => {
  const [source, destination] = domain.buildTransfer("Cash", "Bank", "12.50", "digital", denominations);
  assert.equal(source.digital, -12.5);
  assert.equal(destination.digital, 12.5);
  assert.ok(source.counts.every(count => count === 0));
  assert.ok(destination.counts.every(count => count === 0));
  assert.equal(source.amount + destination.amount, 0);
});

test("cash transfers reject fractional pesos and invalid media", () => {
  assert.throws(() => domain.buildTransfer("Cash", "Bank", "12.50", "cash", denominations), /whole pesos/);
  assert.throws(() => domain.buildTransfer("Cash", "Bank", 12, "crypto", denominations), /medium/);
  assert.throws(() => domain.buildTransfer("Cash", "Cash", 12, "cash", denominations), /different partitions/);
});

test("legacy digital transfer helper remains compatible", () => {
  const [source, destination] = domain.buildDigitalTransfer("Cash", "Bank", 5, denominations);
  assert.equal(source.digital, -5);
  assert.equal(destination.digital, 5);
});
