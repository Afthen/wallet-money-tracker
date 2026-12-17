"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
test("expiring lease reusable workflow is retired",()=>{
 assert.equal(fs.existsSync(path.join(__dirname,"../.github/workflows/agent-lease-authority.yml")),false);
 const workspace=fs.readFileSync(path.join(__dirname,"../.github/workflows/agent-workspace.yml"),"utf8");
 assert.ok(!workspace.includes("agent-lease-authority.yml"));
 assert.ok(!workspace.includes("lease_watch"));
});
test("durable reservation authority is owner-only, trusted-main, and has no time-based ownership operations",()=>{
 const workflow=fs.readFileSync(path.join(__dirname,"../.github/workflows/agent-reservation-authority.yml"),"utf8");
 const action=fs.readFileSync(path.join(__dirname,"../scripts/agent-reservation-authority-action.js"),"utf8");
 assert.ok(workflow.includes("github.ref == 'refs/heads/main' && github.actor == github.repository_owner"));
 assert.ok(workflow.includes("contents: write"));
 assert.ok(workflow.includes("workflow_dispatch:"));
 assert.ok(workflow.includes("options: [acquire, resume, transfer, release]"));
 assert.ok(workflow.includes("options: [completed, abandoned]"));
 for(const legacy of ["ttl_seconds","renew_seconds","poll_seconds","operation: watch","operation: renew","expires_at"]) assert.ok(!workflow.includes(legacy),legacy+" must not exist in durable authority workflow");
 for(const legacy of ["watch","renew","expiresAt","expires_at","workflowRunId"]) assert.ok(!action.includes(legacy),legacy+" must not define durable reservation ownership");
 for(const operation of ["acquire","resume","transfer","release"]) assert.ok(action.includes('operation==="'+operation+'"'));
 assert.ok(!workflow.includes("actions: write"));
});
