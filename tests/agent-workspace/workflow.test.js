"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const workflow=fs.readFileSync(path.join(__dirname,"../../.github/workflows/agent-workspace.yml"),"utf8");

test("workspace dispatch accepts a corrected body edit but ignores unrelated issue edits",()=>{
 assert.match(workflow,/issues:\\s*\\n\\s*types:\\s*\\[opened, edited\\]/);
 assert.match(workflow,/github.event.action == 'opened'[\\s\\S]*github.event.action == 'edited' && github.event.changes.body != null/);
 assert.match(workflow,/github.event.issue.user.login == github.repository_owner/);
 assert.match(workflow,/startsWith\\(github.event.issue.title, '\\[AGENT WORKSPACE\\]'\\)/);
});

test("dispatch executions serialize by issue identity and deduplicate an exact issue revision",()=>{
 assert.match(workflow,/group: agent-workspace-\\$\\{\\{ github.event.issue.id \\|\\| github.run_id \\}\\}/);
 assert.match(workflow,/id: idempotency[\\s\\S]*uses: actions\\/cache@/);
 assert.match(workflow,/key: agent-workspace-dispatch-\\$\\{\\{ github.event.issue.id \\|\\| github.run_id \\}\\}-\\$\\{\\{ github.event.issue.updated_at \\|\\| github.run_id \\}\\}/);
 assert.match(workflow,/steps\\.idempotency\\.outputs\\.cache-hit != 'true'/);
 assert.match(workflow,/steps\\.idempotency\\.outputs\\.cache-hit == 'true'[\\s\\S]*already been processed/);
 assert.match(workflow,/cancel-in-progress: false/);
});

test("cache failure and dispatch claim failure prevent task execution",()=>{
 assert.match(workflow,/steps\\.idempotency\\.outcome == 'success'/);
 assert.match(workflow,/steps\\.record_dispatch\\.outcome == 'success'/);
 assert.match(workflow,/IDEMPOTENCY: \\$\\{\\{ steps.idempotency.outcome \\}\\}/);
 assert.match(workflow,/RECORD_DISPATCH: \\$\\{\\{ steps.record_dispatch.outcome \\}\\}/);
});
