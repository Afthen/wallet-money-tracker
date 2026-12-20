"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");

test("native GitHub branch auto-delete replaces the custom cleanup controller", () => {
  assert.equal(
    fs.existsSync(path.join(root, ".github/workflows/delete-merged-branch.yml")),
    false,
    "the custom pull_request.closed/workflow_dispatch deletion controller must remain retired"
  );
  assert.equal(
    fs.existsSync(path.join(root, "scripts/branch-cleanup.js")),
    false,
    "the custom contents:write deletion helper must remain retired"
  );
});
