"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const workflow = fs.readFileSync(path.join(root, ".github/workflows/agent-workspace.yml"), "utf8");
const runner = fs.readFileSync(path.join(root, "scripts/agent-workspace/commit-apply-runner.js"), "utf8");

function jobBlock(name, nextName) {
  const start = workflow.indexOf("\n  " + name + ":");
  assert.notEqual(start, -1, "missing workflow job " + name);
  const end = nextName ? workflow.indexOf("\n  " + nextName + ":", start + 1) : workflow.length;
  return workflow.slice(start, end < 0 ? workflow.length : end);
}

test("commit writer is a separate, owner-gated, least-privilege job", () => {
  const block = jobBlock("commit_apply", "execute");
  assert.match(block, /name: Apply verified workspace commit/);
  assert.match(block, /contents: write/);
  assert.match(block, /actions: read/);
  assert.match(block, /issues: read/);
  assert.doesNotMatch(block, /pull-requests: write|id-token: write|deployments: write|secrets:/);
  assert.match(block, /github\.actor == github\.repository_owner/);
  assert.match(block, /needs\.lease_acquire\.outputs\.acquired == 'true'/);
  assert.match(block, /needs\.execute\.result == 'success'/);
  assert.match(block, /needs: \[lease_preflight, lease_acquire, execute\]/);
});

test("commit writer checks out trusted controller without credentials and target with the scoped token", () => {
  const block = jobBlock("commit_apply", "execute");
  assert.ok(block.includes("ref: " + "$" + "{{ github.sha }}"));
  assert.match(block, /persist-credentials: false[\s\S]*?path: control-plane/);
  assert.ok(block.includes("ref: " + "$" + "{{ needs.lease_preflight.outputs.branch }}"));
  assert.match(block, /persist-credentials: true[\s\S]*?token: \${{ github.token }}/);
  assert.match(block, /node scripts\/agent-workspace\/commit-apply-runner\.js/);
});

test("lease watcher waits for commit writer on issue dispatch before release", () => {
  const block = jobBlock("lease_watch", "commit_apply");
  assert.match(block, /Apply verified workspace commit/);
  assert.match(block, /Execute an isolated, bounded development task/);
  assert.match(block, /operation: watch/);
});

test("writer revalidates the lease and target ref immediately before a non-force push", () => {
  const revalidate = runner.indexOf("assertActiveLease(latestRegistry");
  const refCheck = runner.indexOf("if (latestRef.object?.sha !== targetBranchSha)");
  const push = runner.indexOf('command("git", ["-C", workspace, "push", "origin"');
  assert.ok(revalidate >= 0 && refCheck > revalidate && push > refCheck);
  const pushLine = runner.slice(push, runner.indexOf("\n", push));
  assert.doesNotMatch(pushLine, /--force/);
  assert.match(runner, /confirmedRef\.object\?\.sha !== commitSha/);
  assert.match(runner, /verifyCreatedCommit/);
});

test("global workflow permissions remain read-only", () => {
  const global = workflow.slice(0, workflow.indexOf("\njobs:"));
  assert.match(global, /contents: read/);
  assert.match(global, /issues: read/);
  assert.doesNotMatch(global, /contents: write/);
});
