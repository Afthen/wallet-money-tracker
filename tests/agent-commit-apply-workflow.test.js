"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const workflow=fs.readFileSync(path.resolve(__dirname,"../../.github/workflows/agent-commit-apply.yml"),"utf8");
test("commit application is manually invoked only by the repository owner on trusted main",()=>{
 assert.ok(workflow.includes("workflow_dispatch:"));
 assert.ok(workflow.includes("github.ref == 'refs/heads/main' && github.actor == github.repository_owner"));
 assert.ok(workflow.includes("cancel-in-progress: false"));
 assert.doesNotMatch(workflow,/^\s{2}(push|pull_request|schedule|workflow_run):/m);
});
test("writer separates trusted control plane from the reserved task branch and uses least privilege",()=>{
 assert.ok(workflow.includes("path: control-plane"));
 assert.ok(workflow.includes("path: workspace"));
 assert.ok(workflow.includes("persist-credentials: false"));
 assert.ok(workflow.includes("persist-credentials: true"));
 assert.ok(workflow.includes("contents: write"));
 assert.ok(workflow.includes("actions: read"));
 assert.ok(workflow.includes("issues: read"));
 assert.doesNotMatch(workflow,/pull-requests:\s*write|id-token:\s*write|deployments:\s*write|secrets:/);
 assert.ok(workflow.includes("node control-plane/scripts/agent-workspace/commit-apply-runner.js"));
});
test("successful commit and interruption reconciliation advance the exact durable reservation checkpoint",()=>{
 assert.ok(workflow.includes("operation: resume"));
 assert.ok(workflow.includes("checkpoint_json: ${{ needs.commit_apply.outputs.checkpoint_json }}"));
 assert.ok(workflow.includes("checkpoint-reconciliation-required"));
 assert.ok(workflow.includes("RESERVATION_ID: ${{ needs.resolve.outputs.reservation_id }}"));
 assert.ok(workflow.includes("CHECKPOINT_SHA: ${{ needs.resolve.outputs.checkpoint_sha }}"));
});
