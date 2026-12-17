"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { escapeMarkdown, renderReadyQueue, buildArtifact } = require("../scripts/render-agent-ready-queue");

const root = path.resolve(__dirname, "..");

function queue(overrides = {}) {
  return {
    ok: true,
    readyCandidates: [{ issue: 554, title: "Ready task", writeSet: ["src/example.js"] }],
    deferredCandidates: [{ issue: 555, title: "Waiting task", reasons: ["dependency #554 is open"] }],
    integrationCandidates: [{ issue: 556, pullRequest: 557, status: "queued", eligible: false, mergeGate: "free", blockers: ["checks pending"], staleReasons: [] }],
    heldGates: [],
    targetBranch: "main",
    targetBranchSha: "b".repeat(40),
    errors: [],
    ...overrides
  };
}

test("ready queue summary presents ready, deferred, integration and held-gate state", () => {
  const summary = renderReadyQueue(queue(), {
    repository: "Afthen/wallet-money-tracker",
    sourceSha: "a".repeat(40),
    workflowRunId: "1234",
    runAttempt: 2
  });
  assert.match(summary, /## Ready tasks \(1\)/);
  assert.match(summary, /#554 — Ready task/);
  assert.match(summary, /src\/example\.js/);
  assert.match(summary, /## Deferred tasks \(1\)/);
  assert.match(summary, /dependency #554 is open/);
  assert.match(summary, /## Integration candidates \(1\)/);
  assert.match(summary, /PR #557/);
  assert.match(summary, /## Held merge gates \(0\)/);
  assert.match(summary, /aaaaaaaaaaaa/);
  assert.match(summary, /bbbbbbbbbbbb/);
});

test("untrusted titles, paths and blocker text cannot inject Markdown or HTML", () => {
  const hostile = queue({
    readyCandidates: [{ issue: 10, title: "<script>alert(1)</script> | [click](https://evil)", writeSet: ["src/a|b.js"] }],
    deferredCandidates: [{ issue: 11, title: "bad ](https://evil)", reasons: ["<img src=x onerror=alert(1)> | **owned**"] }]
  });
  const summary = renderReadyQueue(hostile, { repository: "Afthen/wallet-money-tracker" });
  assert.equal(summary.includes("<script>"), false);
  assert.equal(summary.includes("<img"), false);
  assert.equal(summary.includes("[click]("), false);
  assert.equal(summary.includes("](https://evil)"), false);
  assert.match(summary, /\\\|/);
  assert.match(summary, /&lt;script&gt;/);
  assert.match(escapeMarkdown("a|b"), /a\\\|b/);
});

test("empty queues are explicit and do not imply work was dispatched", () => {
  const summary = renderReadyQueue(queue({
    readyCandidates: [], deferredCandidates: [], integrationCandidates: [], heldGates: []
  }));
  assert.match(summary, /No task is currently classified as ready/);
  assert.match(summary, /No deferred task candidates/);
  assert.match(summary, /No integration candidates recorded/);
  assert.match(summary, /No merge gate is currently held/);
  assert.match(summary, /AI-agent activation: owner-only/);
  assert.match(summary, /does not start, re-trigger, or dispatch an AI agent/);
});

test("artifact is explicitly derived and bound to exact audit and target SHAs", () => {
  const sourceSha = "c".repeat(64);
  const input = queue();
  const artifact = buildArtifact(input, {
    repository: "Afthen/wallet-money-tracker",
    eventName: "issues",
    workflowRunId: "999",
    runAttempt: "1",
    sourceSha,
    generatedAt: "2026-12-17T00:00:00Z"
  });
  assert.equal(artifact.artifactKind, "derived-agent-ready-queue");
  assert.equal(artifact.authoritativeSource, "GitHub issue DAG and live repository records");
  assert.equal(artifact.agentActivation, "owner-only");
  assert.equal(artifact.sourceSha, sourceSha);
  assert.equal(artifact.targetBranchSha, input.targetBranchSha);
  assert.deepEqual(artifact.queue, input);
});

test("malformed or incomplete validator output is rejected", () => {
  assert.throws(() => renderReadyQueue(null), /incomplete or malformed/);
  assert.throws(() => renderReadyQueue({ ok: true, readyCandidates: [] }), /incomplete or malformed/);
});

test("canonical read-only audit validates before rendering and uploads only the successful queue", () => {
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/agent-task-graph-core.yml"), "utf8");
  const validate = workflow.indexOf("node scripts/validate-agent-task-graph.js /tmp/agent-issues.json agent-merge-queue.json /tmp/agent-events.json > /tmp/agent-ready-queue.json");
  const render = workflow.indexOf("node scripts/render-agent-ready-queue.js /tmp/agent-ready-queue.json /tmp/agent-ready-queue-artifact.json");
  const upload = workflow.indexOf("actions/upload-artifact@bbbca2ddaa5d8feaa63e36b76fdaad77386f024f");
  assert.ok(validate >= 0 && render > validate && upload > render);
  assert.match(workflow, /if-no-files-found: error/);
  assert.match(workflow, /retention-days: 30/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.equal(workflow.includes("contents: write"), false);
  assert.equal(workflow.toLowerCase().includes("workflow_dispatch"), false);
});
