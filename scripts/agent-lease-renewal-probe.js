"use strict";

const { spawnSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");

const DEFAULT_DURATION_MS = 660_000;
const DEFAULT_INTERVAL_MS = 60_000;

async function runProbe(options = {}) {
  const durationMs = options.durationMs ?? DEFAULT_DURATION_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const now = options.now || Date.now;
  const sleep = options.sleep || delay;
  const runCommand = options.runCommand || (() => spawnSync("npm", ["test"], {
    stdio: "inherit",
    shell: false,
    windowsHide: true
  }));
  if (!Number.isSafeInteger(durationMs) || durationMs < 600_000) {
    throw new Error("lease renewal probe duration must be at least 600 seconds.");
  }
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1 || intervalMs > 300_000) {
    throw new Error("lease renewal probe interval must be between 1 and 300 seconds.");
  }
  const startedAt = now();
  let iterations = 0;
  while (now() - startedAt < durationMs) {
    const result = runCommand();
    iterations += 1;
    if (result && result.error) throw new Error("regression command could not start: " + result.error.message);
    if (!result || result.status !== 0) {
      throw new Error("regression command failed during lease renewal probe (iteration " + iterations + ").");
    }
    const remaining = durationMs - (now() - startedAt);
    if (remaining > 0) await sleep(Math.min(intervalMs, remaining));
  }
  return { iterations, durationMs: now() - startedAt };
}

if (require.main === module) {
  runProbe().then(result => {
    process.stdout.write("Lease renewal probe completed: " + result.iterations +
      " successful regression run(s) over " + Math.ceil(result.durationMs / 1000) + " seconds.\n");
  }).catch(error => {
    process.stderr.write(String(error.message || error) + "\n");
    process.exitCode = 1;
  });
}

module.exports = { DEFAULT_DURATION_MS, DEFAULT_INTERVAL_MS, runProbe };
