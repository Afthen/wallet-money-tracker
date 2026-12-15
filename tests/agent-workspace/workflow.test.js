"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const workflow=fs.readFileSync(path.join(__dirname,"../../.github/workflows/agent-workspace.yml"),"utf8");

test("workspace dispatch accepts a corrected body edit but ignores unrelated issue edits",()=>{
 assert.ok(workflow.includes("types: [opened, edited]"));
 assert.ok(workflow.includes("github.event.action == 'opened'"));
 assert.ok(workflow.includes("github.event.action == 'edited' && github.event.changes.body != null"));
 assert.ok(workflow.includes("github.event.issue.user.login == github.repository_owner"));
 assert.ok(workflow.includes("startsWith(github.event.issue.title, '[AGENT WORKSPACE]')"));
});

test("dispatch executions serialize by issue identity and deduplicate an exact issue revision",()=>{
 assert.ok(workflow.includes("group: agent-workspace-${{ github.event.issue.id || github.run_id }}"));
 assert.ok(workflow.includes("id: idempotency"));
 assert.ok(workflow.includes("github.event_name == 'issues'"));
 assert.ok(workflow.includes("github.event_name == 'workflow_dispatch' ||"));
 assert.ok(workflow.includes("uses: actions/cache@"));
 assert.ok(workflow.includes("key: agent-workspace-dispatch-${{ github.event.issue.id || github.run_id }}-${{ github.event.issue.updated_at || github.run_id }}"));
 assert.ok(workflow.includes("steps.idempotency.outputs.cache-hit != 'true'"));
 assert.ok(workflow.includes("This exact issue revision has already been processed"));
 assert.ok(workflow.includes("cancel-in-progress: false"));
});

test("cache and dispatch-claim failures prevent task execution",()=>{
 assert.ok(workflow.includes("steps.idempotency.outcome == 'success'"));
 assert.ok(workflow.includes("steps.record_dispatch.outcome == 'success'"));
 assert.ok(workflow.includes("IDEMPOTENCY: ${{ steps.idempotency.outcome }}"));
 assert.ok(workflow.includes("RECORD_DISPATCH: ${{ steps.record_dispatch.outcome }}"));
});
