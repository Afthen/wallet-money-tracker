"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const workspace=require("../scripts/agent-workspace/reservation-preflight");
function normalized(overrides={}){return{taskId:"repository-checks",commitSha:"c".repeat(64),execution:{executionId:"exec-12345-1"},files:[],...overrides};}
test("workspace preflight preserves source-native issue creation timestamps",()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),"wallet-reservation-event-")),file=path.join(dir,"event.json");
 fs.writeFileSync(file,JSON.stringify({issue:{created_at:"2026-12-15T00:27:05Z",updated_at:"2026-12-16T02:00:00Z"}}));
 assert.equal(workspace.executionOccurredAt({GITHUB_EVENT_NAME:"issues",GITHUB_EVENT_PATH:file}),"2026-12-15T00:27:05Z");
 fs.rmSync(dir,{recursive:true,force:true});
});
test("issue reservation binds stable task identity, source and target SHA, and initial checkpoint",()=>{
 const source="c".repeat(64),target="d".repeat(64),result=workspace.durableReservationRequest(normalized({sourceSha:source,commitSha:target,files:[{operation:"write",path:"src/a.js"}]}),{checkpoint:{branch:"feat/issue-42",base:source},writeSet:["src/a.js","tests/a.test.js"],sharedResources:["task-graph"]},42,{GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"},{},target);
 assert.equal(result.requiresReservation,true);assert.equal(result.request.taskId,"issue-42");assert.equal(result.request.ownerId,"afthen");
 assert.equal(result.request.sourceSha,source);assert.equal(result.request.targetBranchSha,target);
 assert.deepEqual(result.request.writeSet,["src/a.js","tests/a.test.js"]);
 assert.deepEqual(result.checkpoint,{sourceSha:source,checkpointSha:target});
});
test("same task resumes with immutable request digest and a newer verified checkpoint",()=>{
 const source="c".repeat(64),initial="d".repeat(64),resumed="e".repeat(64),metadata={checkpoint:{branch:"feat/issue-44",base:source},writeSet:["src/a.js"],sharedResources:[]},env={GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"};
 const first=workspace.durableReservationRequest(normalized({sourceSha:source,commitSha:initial,files:[{operation:"write",path:"src/a.js"}]}),metadata,44,env,{},initial);
 const next=workspace.durableReservationRequest(normalized({sourceSha:source,commitSha:resumed,files:[{operation:"write",path:"src/a.js"}]}),metadata,44,env,{},initial);
 assert.equal(first.request.requestDigest,next.request.requestDigest);assert.equal(first.request.reservationId,next.request.reservationId);
 assert.deepEqual(next.checkpoint,{sourceSha:source,checkpointSha:resumed});
});
test("request paths outside the task write set fail closed",()=>{
 assert.throws(()=>workspace.durableReservationRequest(normalized({files:[{operation:"write",path:"src/secret.js"}]}),{checkpoint:{branch:"feat/issue-42"},writeSet:["src/a.js"],sharedResources:[]},42,{GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"},{}, "d".repeat(64)),/outside the task's declared reservation writeSet/);
});
test("durable writes require exact target SHA and reject protected refs",()=>{
 const n=normalized({files:[{operation:"write",path:"src/a.js"}]}),env={GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"};
 assert.throws(()=>workspace.durableReservationRequest(n,{checkpoint:{branch:"feat/issue-42"},writeSet:["src/a.js"],sharedResources:[]},42,env,{},undefined),/target branch SHA/);
 assert.throws(()=>workspace.durableReservationRequest(n,{checkpoint:{branch:"main"},writeSet:["src/a.js"],sharedResources:[]},42,env,{},"d".repeat(64)),/protected control-plane refs/);
});
test("read-only tasks do not acquire reservations",()=>{
 const result=workspace.durableReservationRequest(normalized(),{checkpoint:{branch:"main"},writeSet:[],sharedResources:[]},42,{GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"},{},undefined);
 assert.equal(result.requiresReservation,false);assert.equal(result.request,null);assert.equal(result.checkpoint,null);
});
test("shared-resource-only tasks still require a durable reservation",()=>{
 const result=workspace.durableReservationRequest(normalized({commitSha:"d".repeat(64)}),{checkpoint:{branch:"feat/issue-43"},writeSet:[],sharedResources:["release-manifest"]},43,{GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"},{}, "d".repeat(64));
 assert.equal(result.requiresReservation,true);assert.deepEqual(result.request.writeSet,[]);assert.deepEqual(result.request.sharedResources,["release-manifest"]);
});
