"use strict";

const { spawnSync } = require("node:child_process");

const packages = [
  "axe-core@4.10.3",
  "html-validate@10.5.0",
  "stylelint@16.16.0",
  "lighthouse@12.8.2",
  "netmask@2.1.2",
  "pngjs@7.0.0"
];

const args = [
  "install",
  "--no-save",
  "--package-lock=false",
  "--no-audit",
  "--no-fund",
  ...(process.env.AGENT_WORKSPACE_TASK === "true" ? ["--ignore-scripts"] : []),
  ...packages
];
const result = spawnSync("npm", args, { stdio: "inherit" });

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
