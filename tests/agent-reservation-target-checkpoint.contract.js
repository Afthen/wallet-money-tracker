"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {reservationRequest}=require("../scripts/agent-workspace/reservation-request");
const sourceSha="a".repeat(64),targetBranchSha="b".repeat(64);
function makeRequest(target=targetBranchSha,source=sourceSha){
 return reservationRequest(
  {taskId:"repository-checks",sourceSha:source,commitSha:target,files:[{operation:"write",path:"src/a.js"}]},
  {checkpoint:{branch:"feat/task-403",base:sourceSha},writeSet:["src/a.js"],sharedResources:[]},
  403,
  {GITHUB_EVENT_NAME:"issues",REPOSITORY_OWNER:"Afthen"},
  {},
  target
 );
}
test("durable reservation keeps immutable source SHA distinct from initial branch checkpoint",()=>{
 const value=makeRequest();
 assert.equal(value.request.taskId,"issue-403");
 assert.equal(value.request.sourceSha,sourceSha);
 assert.equal(value.request.targetBranchSha,targetBranchSha);
 assert.deepEqual(value.checkpoint,{sourceSha,checkpointSha:targetBranchSha});
});
test("durable reservation rejects missing target SHA and source/checkpoint confusion",()=>{
 assert.throws(()=>makeRequest(null),/target branch SHA/);
 assert.throws(()=>makeRequest(targetBranchSha,"c".repeat(64)),/immutable task source SHA/);
});
