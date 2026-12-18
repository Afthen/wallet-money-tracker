"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {reservationRequest}=require("../scripts/agent-workspace/reservation-request");
const S="a".repeat(64),T="b".repeat(64);
const normalized=(o={})=>({taskId:"repository-checks",commitSha:S,files:[],...o});
test("issue reservation identity is stable and captures source plus target SHAs",()=>{const x=reservationRequest(normalized({files:[{operation:"write",path:"src/a.js"}]}),{checkpoint:{branch:"feat/issue-42"},writeSet:["src/a.js","tests/a.test.js"],sharedResources:["graph-manifest"]},42,{GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"},{},T);assert.equal(x.request.taskId,"issue-42");assert.equal(x.request.ownerId,"afthen");assert.equal(x.request.sourceSha,S);assert.equal(x.request.targetBranchSha,T);assert.deepEqual(x.request.writeSet,["src/a.js","tests/a.test.js"]);assert.deepEqual(x.checkpoint,{sourceSha:S,checkpointSha:S});});
test("reservation rejects missing target SHA and undeclared paths",()=>{assert.throws(()=>reservationRequest(normalized(),{checkpoint:{branch:"feat/42"},writeSet:["src/a.js"],sharedResources:[]},42,{GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"},{},undefined),/target branch SHA/);assert.throws(()=>reservationRequest(normalized({files:[{operation:"write",path:"src/private.js"}]}),{checkpoint:{branch:"feat/42"},writeSet:["src/a.js"],sharedResources:[]},42,{GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"},{},T),/outside the task's declared reservation writeSet/);});
test("read-only requests bypass reservation only when no declared outputs exist",()=>{const x=reservationRequest(normalized(),{checkpoint:{branch:"main"},writeSet:[],sharedResources:[]},42,{GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"},{},T);assert.equal(x.requiresReservation,false);assert.equal(x.request,null);});

test("issue dispatch forwards the validated request into the workspace execution job",()=>{
 const workflow=fs.readFileSync(path.join(__dirname,"../.github/workflows/agent-workspace.yml"),"utf8");
 const preflight=workflow.slice(workflow.indexOf("  reservation_preflight:"),workflow.indexOf("\n  reservation_acquire:"));
 const execute=workflow.slice(workflow.indexOf("\n  execute:\n"),workflow.indexOf("\n  commit_apply:"));
 assert.match(preflight,/request_json:\s*\$\{\{\s*steps\.reservation_request\.outputs\.request_json\s*\}\}/);
 assert.match(preflight,/execution_profile:\s*\$\{\{\s*steps\.reservation_request\.outputs\.execution_profile\s*\}\}/);
 assert.match(execute,/REQUEST_JSON:\s*\$\{\{\s*needs\.reservation_preflight\.outputs\.request_json\s*\}\}/);
 assert.match(execute,/TASK_ID:\s*\$\{\{\s*needs\.reservation_preflight\.outputs\.task_id\s*\}\}/);
 assert.match(execute,/EXECUTION_PROFILE:\s*\$\{\{\s*needs\.reservation_preflight\.outputs\.execution_profile\s*\}\}/);
 assert.doesNotMatch(execute,/REQUEST_JSON:\s*\$\{\{\s*inputs\.request_json/);
});
