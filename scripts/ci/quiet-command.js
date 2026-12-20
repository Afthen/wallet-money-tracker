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

function isPassingTapRecord(line) {
  if (!line.startsWith("ok ")) return false;
  const separator = line.indexOf(" ", 3);
  const numberText = separator === -1 ? line.slice(3) : line.slice(3, separator);
  if (numberText.length === 0) return false;
  for (const character of numberText) {
    const code = character.charCodeAt(0);
    if (code < 48 || code > 57) return false;
  }
  const number = Number(numberText);
  return Number.isSafeInteger(number) && number > 0;
}

const summaryKeys = [
  "tests", "suites", "pass", "fail", "cancelled", "skipped", "todo", "duration_ms"
];

function summaryValue(line) {
  if (!line.startsWith("# ")) return null;
  const content = line.slice(2);
  const separator = content.indexOf(" ");
  if (separator === -1) return null;
  const key = content.slice(0, separator);
  if (!summaryKeys.includes(key)) return null;
  return line;
}

const lines = stdout.replaceAll("\r\n", "\n").split("\n");
const summary = lines.map(summaryValue).filter(Boolean);

if (result.error || result.status !== 0) {
  const diagnostic = lines
    .filter(line => !isPassingTapRecord(line) && summaryValue(line) === null)
    .join("\n")
    .trim();
  if (diagnostic) process.stderr.write(diagnostic + "\n");
  if (stderr) process.stderr.write(stderr);
  if (result.error) process.stderr.write(result.error.message + "\n");
  process.exitCode = result.status === null || result.status === undefined ? 1 : result.status;
} else if (stderr) {
  process.stderr.write(stderr);
}

if (summary.length) {
  process.stdout.write(summary.join("\n") + "\n");
} else if (result.status === 0) {
  process.stdout.write("PASS " + [command, ...args].join(" ") + "\n");
}
