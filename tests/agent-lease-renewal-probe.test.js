"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { runProbe } = require("../scripts/agent-lease-renewal-probe");

test("lease renewal probe repeats successful regression runs through its minimum duration", async () => {
  let now = 0;
  let runs = 0;
  const waits = [];
  const result = await runProbe({
    durationMs: 600_000,
    intervalMs: 200_000,
    now: () => now,
    sleep: async milliseconds => { waits.push(milliseconds); now += milliseconds; },
    runCommand: () => { runs += 1; return { status: 0 }; }
  });
  assert.equal(result.iterations, 3);
  assert.equal(result.durationMs, 600_000);
  assert.equal(runs, 3);
  assert.deepEqual(waits, [200_000, 200_000, 200_000]);
});

test("lease renewal probe fails immediately when a regression run fails", async () => {
  let runs = 0;
  await assert.rejects(runProbe({
    durationMs: 600_000,
    intervalMs: 60_000,
    now: () => 0,
    sleep: async () => {},
    runCommand: () => { runs += 1; return { status: 1 }; }
  }), /regression command failed/);
  assert.equal(runs, 1);
});

test("lease renewal probe refuses a duration shorter than the renewal interval", async () => {
  await assert.rejects(runProbe({ durationMs: 599_999 }), /at least 600 seconds/);
});
