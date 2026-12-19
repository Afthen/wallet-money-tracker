"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const reservation=require("../agent-reservation-registry");
const {parseTaskMetadata,assertActiveReservation,safeExtractArchive,buildPushArgs,verifyCheckpointReconciliation}=require("./commit-apply-runner");
const {createCommitIntent}=require("./create-commit-intent");
const SOURCE="a".repeat(64),TARGET="b".repeat(64),BRANCH="refs/heads/feat/508-lease-held-commit-apply";
function metadata(){return{schemaVersion:1,issue:508,readiness:"active",writeSet:["scripts/agent-workspace/commit-apply.js"],sharedResources:[],checkpoint:{branch:BRANCH,base:SOURCE}};}
function issueBody(value=metadata()){return"Task\n<!-- agent-task:v1 -->\n```json\n"+JSON.stringify(value,null,2)+"\n```\n<!-- /agent-task:v1 -->";}
function activeReservation(){
 const request=reservation.normalizeRequest({taskId:"repository-checks",ownerId:"afthen",branch:BRANCH,sourceSha:SOURCE,targetBranchSha:TARGET,writeSet:["scripts/agent-workspace/commit-apply.js"],sharedResources:[]});
 return reservation.acquire(reservation.createEmptyRegistry("2026-12-16T13:00:00.000Z"),request,{now:"2026-12-16T13:00:00.000Z",checkpoint:{sourceSha:SOURCE,checkpointSha:TARGET}});
}
test("parses exactly one versioned task metadata block",()=>{
 assert.deepEqual(parseTaskMetadata(issueBody()),metadata());assert.throws(()=>parseTaskMetadata("no metadata"),/exactly one/);assert.throws(()=>parseTaskMetadata(issueBody()+issueBody()),/exactly one/);assert.throws(()=>parseTaskMetadata(issueBody({...metadata(),schemaVersion:2})),/version 1/);
});
test("requires the exact active durable reservation identity, fencing token, checkpoint and write set",()=>{
 const acquired=activeReservation(),entry=acquired.reservation,input={reservationId:entry.reservationId,fencingToken:entry.fencingToken,issue:508,branch:entry.branch,writeSet:entry.writeSet,sharedResources:entry.sharedResources,sourceSha:SOURCE,targetBranchSha:TARGET,checkpointSha:TARGET};
 assert.equal(assertActiveReservation(acquired.registry,input).reservationId,entry.reservationId);
 assert.throws(()=>assertActiveReservation(acquired.registry,{...input,fencingToken:entry.fencingToken+1}),/identity/);
 assert.throws(()=>assertActiveReservation(acquired.registry,{...input,checkpointSha:SOURCE}),/identity/);
 assert.throws(()=>assertActiveReservation(acquired.registry,{...input,writeSet:["docs/other.md"]}),/identity/);
});
test("rejects traversal and absolute paths before extracting artifact ZIP",()=>{
 const execute=(command,args)=>{if(args[0]==="-Z")return"request.json\n../escape";throw new Error("extraction must not run for an unsafe archive");};
 assert.throws(()=>safeExtractArchive("artifact.zip","output",execute),/traversal|relative POSIX/);
 const absolute=(command,args)=>args[0]==="-Z"?"/tmp/escape":"";
 assert.throws(()=>safeExtractArchive("artifact.zip","output",absolute),/absolute path/);
});
test("rejects symbolic links in artifact ZIP before extraction",()=>{
 const execute=(command,args)=>{if(args[0]==="-Z")return"request.json";if(args[0]==="-l")return"lrwxrwxrwx 1 runner runner 4 Dec 16 13:00 link -> /tmp";throw new Error("extraction must not run for a symlink archive");};
 assert.throws(()=>safeExtractArchive("artifact.zip","output",execute),/symbolic link/);
});
test("writer workflow is owner-triggered, separate from the workspace runner, and advances checkpoints",()=>{
 const workflow=fs.readFileSync(path.resolve(__dirname,"../../.github/workflows/agent-commit-apply.yml"),"utf8");
 assert.ok(workflow.includes("workflow_dispatch:"));assert.ok(workflow.includes("github.actor == github.repository_owner"));
 assert.ok(workflow.includes("operation: resume"));assert.ok(workflow.includes("checkpoint_json:"));
 assert.ok(workflow.includes("path: control-plane"));assert.ok(workflow.includes("path: workspace"));
 assert.ok(workflow.includes("cancel-in-progress: false"));assert.doesNotMatch(workflow,/pull-requests:\s*write|id-token:\s*write|deployments:\s*write|secrets:/);
});
test("push uses the exact old checkpoint SHA as a compare-and-swap lease",()=>{
 assert.deepEqual(buildPushArgs("feat/nested/task","a".repeat(64),"b".repeat(64)),["push","origin","--force-with-lease=refs/heads/feat/nested/task:"+"b".repeat(64),"a".repeat(64)+":refs/heads/feat/nested/task"]);
 assert.throws(()=>buildPushArgs("feat/task","bad","b".repeat(64)),/exact commit and expected-old SHA/);
 assert.throws(()=>buildPushArgs("main","a".repeat(64),"b".repeat(64)),/protected/i);
});
test("interrupted branch push is reconciled only for an exact direct child with matching reservation trailers",()=>{
 const acquired=activeReservation(),entry=acquired.reservation,commitSha="c".repeat(64),occurredAt="2026-12-16T14:00:00.000Z";
 const message=["Apply verified workspace patch for issue #508","","Task-Id: issue-508","Execution-Id: exec-508-1","Event-Id: commit-123-1","Run-Id: 123","Occurred-At: "+occurredAt,"Reservation-Id: "+entry.reservationId,"Fencing-Token: "+entry.fencingToken,"Source-SHA: "+SOURCE,"Target-Branch-SHA: "+TARGET,"Checkpoint-SHA: "+TARGET].join("\n");
 const commit={sha:commitSha,branch:BRANCH,parentShas:[TARGET],committerDate:occurredAt,message,paths:["scripts/agent-workspace/commit-apply.js"]};
 const result=verifyCheckpointReconciliation(commit,{branch:BRANCH,branchHeadSha:commitSha,expectedCheckpointSha:TARGET,issue:508,reservationId:entry.reservationId,fencingToken:entry.fencingToken,sourceSha:SOURCE,targetBranchSha:TARGET,writeSet:entry.writeSet});
 assert.deepEqual(result,{sourceSha:SOURCE,expectedCheckpointSha:TARGET,checkpointSha:commitSha});
 assert.throws(()=>verifyCheckpointReconciliation({...commit,parentShas:["d".repeat(64)]},{branch:BRANCH,branchHeadSha:commitSha,expectedCheckpointSha:TARGET,issue:508,reservationId:entry.reservationId,fencingToken:entry.fencingToken,sourceSha:SOURCE,targetBranchSha:TARGET,writeSet:entry.writeSet}),/direct child/);
 assert.throws(()=>verifyCheckpointReconciliation({...commit,paths:["package.json"]},{branch:BRANCH,branchHeadSha:commitSha,expectedCheckpointSha:TARGET,issue:508,reservationId:entry.reservationId,fencingToken:entry.fencingToken,sourceSha:SOURCE,targetBranchSha:TARGET,writeSet:entry.writeSet}),/outside the reserved write set/);
});
test("commit event identity is persisted from matching accepted and normalized request envelopes",()=>{
 const crypto=require("node:crypto");
 const execution={taskId:"repository-checks",executionId:"exec-508-123-1",eventId:"evt-508-123-1",runId:"123"};
 const file={operation:"write",path:"scripts/agent-workspace/commit-apply.js",content:"synthetic"};
 const request={schemaVersion:1,requestId:"req-508-123",taskId:"repository-checks",executionProfile:"github-hosted-ephemeral",sourceSha:SOURCE,commitSha:TARGET,execution,files:[file]};
 const acceptedRequest={schemaVersion:1,status:"accepted",requestId:request.requestId,taskId:request.taskId,executionProfile:request.executionProfile,sourceSha:SOURCE,commitSha:TARGET,execution,files:[{operation:"write",path:file.path,sha256:crypto.createHash("sha256").update(file.content).digest("hex")}]};
 const result={status:"success",requestId:request.requestId,taskId:request.taskId,executionProfile:request.executionProfile,execution,requestedCommitSha:TARGET,checkedOutCommitSha:TARGET,changedPaths:[file.path]};
 const first=createCommitIntent({request,acceptedRequest,result,runId:"123",runAttempt:"1"});
 const retry=createCommitIntent({request,acceptedRequest,result,runId:"123",runAttempt:"1"});
 assert.deepEqual(first,retry);assert.equal(first.commitEventId,"commit-123-1");assert.equal(first.sourceEventId,execution.eventId);assert.notEqual(first.commitEventId,first.sourceEventId);assert.equal(Object.hasOwn(first,"occurredAt"),false);
 assert.throws(()=>createCommitIntent({request,acceptedRequest,result:{...result,status:"failure"},runId:"123",runAttempt:"1"}),/successful execution result/);
});
