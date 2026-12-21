"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const runtime = fs.readFileSync(path.join(__dirname, "../js/reconciliation-controller.js"), "utf8");
const context = {};
vm.runInNewContext(runtime, context);
const controller = context.WalletReconciliationController;
const denominations = [1000, 500, 200, 100, 50, 20, 10, 5, 1];

function correctionInput(overrides = {}) {
  return {
    account: "wallet",
    displayName: "Wallet",
    expectedCounts: Array(9).fill(0),
    countedCounts: Array(9).fill(0),
    expectedDigitalCents: 0,
    countedDigitalCents: 0,
    denominations,
    ...overrides
  };
}

test("digital amounts parse as exact whole cents", () => {
  assert.equal(controller.parseDigitalCents("0"), 0);
  assert.equal(controller.parseDigitalCents("123"), 12300);
  assert.equal(controller.parseDigitalCents("123.4"), 12340);
  assert.equal(controller.parseDigitalCents("123.45"), 12345);
});

test("digital amounts reject invalid notation, negative values, fractional cents, and unsafe precision", () => {
  for (const value of ["", "-1", "+1", "1.001", "1e2", "1,000.00", "90071992547409.92"]) {
    assert.throws(() => controller.parseDigitalCents(value), /whole cents/);
  }
});

test("physical reconciliation builds positive and negative signed corrections", () => {
  const positive = controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0],
    countedCounts: [2, 0, 0, 0, 0, 0, 0, 0, 0]
  }));
  assert.equal(positive.deltaTotalCents, 100000);
  assert.equal(positive.movement.amount, 1000);
  assert.deepEqual(Array.from(positive.movement.counts), [1, 0, 0, 0, 0, 0, 0, 0, 0]);

  const negative = controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [2, 0, 0, 0, 0, 0, 0, 0, 0],
    countedCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0]
  }));
  assert.equal(negative.deltaTotalCents, -100000);
  assert.equal(negative.movement.amount, -1000);
  assert.deepEqual(Array.from(negative.movement.counts), [-1, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test("digital-only reconciliation preserves exact cents", () => {
  const result = controller.buildCorrectionMovement(correctionInput({
    expectedDigitalCents: 12345,
    countedDigitalCents: 23456
  }));
  assert.equal(result.deltaTotalCents, 11111);
  assert.equal(result.movement.digital, 111.11);
  assert.equal(result.movement.amount, 111.11);
});

test("mixed reconciliation combines cash and digital differences in one movement", () => {
  const result = controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0],
    countedCounts: Array(9).fill(0),
    expectedDigitalCents: 1025,
    countedDigitalCents: 116025
  }));
  assert.equal(result.deltaTotalCents, 15000);
  assert.equal(result.movement.amount, 150);
  assert.equal(result.movement.digital, 1150);
  assert.deepEqual(Array.from(result.movement.counts), [-1, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test("matching balances produce no movement", () => {
  const result = controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0],
    countedCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0],
    expectedDigitalCents: 12345,
    countedDigitalCents: 12345
  }));
  assert.equal(result.movement, null);
  assert.equal(result.deltaTotalCents, 0);
});

test("zero-net denomination differences remain represented in the correction", () => {
  const result = controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [1, 0, 0, 0, 0, 0, 0, 0, 0],
    countedCounts: [0, 0, 0, 10, 0, 0, 0, 0, 0]
  }));
  assert.notEqual(result.movement, null);
  assert.equal(result.deltaTotalCents, 0);
  assert.equal(result.movement.amount, 0);
  assert.deepEqual(Array.from(result.movement.counts), [-1, 0, 0, 10, 0, 0, 0, 0, 0]);
});

test("correction construction rejects invalid identity, count values, cents, and unsafe totals", () => {
  assert.throws(() => controller.buildCorrectionMovement(correctionInput({ account: "" })), /partition identity/);
  assert.throws(() => controller.buildCorrectionMovement(correctionInput({ countedCounts: [0] })), /all nine denomination counts/);
  assert.throws(() => controller.buildCorrectionMovement(correctionInput({
    countedCounts: [-1, 0, 0, 0, 0, 0, 0, 0, 0]
  })), /non-negative whole numbers/);
  assert.throws(() => controller.buildCorrectionMovement(correctionInput({
    countedCounts: [0.5, 0, 0, 0, 0, 0, 0, 0, 0]
  })), /non-negative whole numbers/);
  assert.throws(() => controller.buildCorrectionMovement(correctionInput({
    countedDigitalCents: -1
  })), /non-negative whole cents/);
  assert.throws(() => controller.buildCorrectionMovement(correctionInput({
    expectedCounts: [Number.MAX_SAFE_INTEGER, 0, 0, 0, 0, 0, 0, 0, 0]
  })), /safe integer range/);
});

test("correction construction does not mutate expected or counted snapshots", () => {
  const expectedCounts = [1, 0, 0, 0, 0, 0, 0, 0, 0];
  const countedCounts = [2, 0, 0, 0, 0, 0, 0, 0, 0];
  const expectedSnapshot = expectedCounts.slice();
  const countedSnapshot = countedCounts.slice();
  controller.buildCorrectionMovement(correctionInput({ expectedCounts, countedCounts }));
  assert.deepEqual(expectedCounts, expectedSnapshot);
  assert.deepEqual(countedCounts, countedSnapshot);
});
