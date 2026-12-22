"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const domain = require("../js/domain.js");

test("daily goal schedules include each calendar date through the target", () => {
  assert.deepEqual(domain.goalOccurrenceDates("2026-12-20", "2026-12-23", { frequency: "daily" }), ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"]);
});

test("weekly goal schedules honor the selected weekday and target boundary", () => {
  assert.deepEqual(domain.goalOccurrenceDates("2026-12-20", "2027-01-10", { frequency: "weekly", weekday: 2 }), ["2026-12-22", "2026-12-29", "2027-01-05"]);
});

test("monthly goal schedules clamp long month-days without drifting", () => {
  assert.deepEqual(domain.goalOccurrenceDates("2026-12-20", "2027-02-28", { frequency: "monthly", monthDay: 31 }), ["2026-12-31", "2027-01-31", "2027-02-28"]);
});

test("goal recovery separates missed top-ups from future top-ups", () => {
  const plan = domain.calculateGoalRecovery(50000, 20000, ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23"], new Set(["2026-12-20", "2026-12-21"]), "2026-12-22", 10000);
  assert.deepEqual(plan.dueDates, ["2026-12-22"]);
  assert.deepEqual(plan.futureDates, ["2026-12-23"]);
  assert.equal(plan.catchUpCents, 10000);
  // Today's top-up is one of the remaining ticks.
  assert.equal(plan.spreadCents, 15000);
  assert.equal(domain.roundContribution(3334), 3500);
  assert.equal(domain.roundContribution(123456), 125000);
});

test("goal recovery caps catch-up at the remaining target and handles expired schedules", () => {
  const plan = domain.calculateGoalRecovery(25000, 20000, ["2026-12-20", "2026-12-21"], new Set(), "2026-12-22", 10000);
  assert.deepEqual(plan.dueDates, ["2026-12-20", "2026-12-21"]);
  assert.deepEqual(plan.futureDates, []);
  assert.equal(plan.catchUpCents, 5000);
  assert.equal(plan.spreadCents, 5000);
  assert.equal(plan.nextDueDate, "2026-12-20");
});
