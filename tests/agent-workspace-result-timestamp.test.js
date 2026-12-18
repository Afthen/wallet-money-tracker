const test = require("node:test");
const assert = require("node:assert/strict");
const { validateResult } = require("../scripts/agent-workspace/execute");

test("normalized execution results reject duplicated GitHub event timestamps", () => {
  assert.throws(
    () => validateResult({ execution: { occurredAt: "2026-12-14T00:00:00Z" } }),
    /must not duplicate GitHub source-native event timestamps/
  );
});
