"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("UI quality tool installer pins the published netmask release", () => {
  const installer = fs.readFileSync(path.join(__dirname, "../../scripts/ui-quality/install-tools.js"), "utf8");
  assert.ok(installer.includes("\"netmask@2.1.2\""));
  assert.equal(installer.includes("netmask@2.1.3"), false);
});
