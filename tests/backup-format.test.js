"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const domain = require("../js/domain.js");

test("portable backup codecs are absent from the wallet domain runtime", () => {
  assert.equal(domain.createBackupV2, undefined);
  assert.equal(domain.validateBackup, undefined);
  assert.equal(domain.planBackupRestore, undefined);
  assert.equal(domain.stableSerialize, undefined);
});
