"use strict";

const { spawnSync } = require("node:child_process");

const [command, ...args] = process.argv.slice(2);
if (!command) {
  process.stderr.write("Usage: node scripts/ci/quiet-command.js <executable> [args...]\n");
  process.exit(2);
}

const result = spawnSync(command, args, {
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
  env: process.env
});

const stdout = result.stdout || "";
const stderr = result.stderr || "";
const output = stdout + stderr;

if (result.error || result.status !== 0) {
  const diagnostic = output
    .split(/\r?\n/)
    .filter(line => !/^ok \d+(?: - .*)?$/.test(line) && !/^# Subtest: /.test(line))
    .join("\n")
    .trim();
  if (diagnostic) process.stderr.write(diagnostic + "\n");
  if (result.error) process.stderr.write(result.error.message + "\n");
  process.exitCode = result.status === null || result.status === undefined ? 1 : result.status;
}

if (stderr) process.stderr.write(stderr);

const summary = stdout.match(/^# (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) .+$/gm) || [];
if (summary.length) {
  process.stdout.write(summary.join("\n") + "\n");
} else {
  process.stdout.write("PASS " + [command, ...args].join(" ") + "\n");
}
