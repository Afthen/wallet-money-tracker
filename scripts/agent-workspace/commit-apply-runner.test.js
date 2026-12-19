"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const reservation=require("../agent-reservation-registry");
const {parseTaskMetadata,assertActiveReservation,safeExtractArchive,buildPushArgs,verifyCheckpointReconciliation}=require("./commit-apply-runner");
const {createCommitIntent}=require("./create-commit-intent");
const SOURCE="a".repeat(64),TARGET="b".repeat(64),BRANCH="refs/heads/feat/508-lease-held-commit-apply";
function metadata(){return{schemaVersion:1,issue:508,readiness:"active",writeSet:["scripts/agent-workspace/commit-apply.js"],sharedResources:[],checkpoint:{branch:BRANCH,base:SOURCE}};}
function issueBody(value=metadata()){return"Task\n<!-- agent-task:v1 -->\n```json\n"+JSON.stringify(value,null,2)+"\n```\n<!-- /agent-task:v1 -->";}
function activeReservation(){
 const request=reservation.normalizeRequest({taskId:"issue-508",ownerId:"afthen",branch:BRANCH,sourceSha:SOURCE,targetBranchSha:TARGET,writeSet:["scripts/agent-workspace/commit-apply.js"],sharedResources:[]});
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


// Commit-intent producer contract tests.
const intentRunId = "123456789";
const intentRunAttempt = "2";
const intentRequest = {
 schemaVersion:1,requestId:"req-0123456789abcdef0123456789abcdef",taskId:"repository-checks",
 executionProfile:"github-hosted-ephemeral",sourceSha:"a".repeat(40),commitSha:"b".repeat(40),
 execution:{taskId:"repository-checks",executionId:"exec-123",eventId:"evt-123",runId:intentRunId},
 files:[{operation:"write",path:"src/example.js",content:"example"}]
};
const intentAcceptedRequest = {
 schemaVersion:1,status:"accepted",requestId:intentRequest.requestId,taskId:intentRequest.taskId,
 executionProfile:intentRequest.executionProfile,sourceSha:intentRequest.sourceSha,commitSha:intentRequest.commitSha,
 execution:intentRequest.execution,
 files:[{operation:"write",path:"src/example.js",sha256:require("node:crypto").createHash("sha256").update("example").digest("hex")}]
};
const intentResult = {
 status:"success",requestId:intentRequest.requestId,taskId:intentRequest.taskId,
 executionProfile:intentRequest.executionProfile,execution:intentRequest.execution,
 requestedCommitSha:intentRequest.commitSha,checkedOutCommitSha:intentRequest.commitSha,
 changedPaths:["src/example.js"]
};
const makeIntent = overrides => createCommitIntent({
 request:intentRequest,acceptedRequest:intentAcceptedRequest,
 result:{...intentResult,...(overrides||{})},runId:intentRunId,runAttempt:intentRunAttempt
});

test("commit-intent producer requires matching accepted and normalized request identity",()=>{
 const intent=makeIntent();
 assert.equal(intent.status,"ready");
 assert.equal(intent.runId,intentRunId);
 assert.equal(intent.runAttempt,intentRunAttempt);
 assert.equal(intent.requestId,intentRequest.requestId);
 assert.equal(intent.executionId,intentRequest.execution.executionId);
 assert.equal(intent.sourceEventId,intentRequest.execution.eventId);
 assert.equal(intent.commitEventId,"commit-"+intentRunId+"-"+intentRunAttempt);
 assert.deepEqual(intent.changedPaths,["src/example.js"]);
 assert.throws(()=>createCommitIntent({request:intentRequest,acceptedRequest:{...intentAcceptedRequest,requestId:"other"},result:intentResult,runId:intentRunId,runAttempt:intentRunAttempt}),/exact normalized request identity/);
 assert.throws(()=>makeIntent({checkedOutCommitSha:"c".repeat(40)}),/exact normalized request identity/);
 assert.throws(()=>createCommitIntent({request:{...intentRequest,execution:{...intentRequest.execution,runId:"999"}},acceptedRequest:intentAcceptedRequest,result:intentResult,runId:intentRunId,runAttempt:intentRunAttempt}),/owning workflow run/);
 assert.throws(()=>createCommitIntent({request:{...intentRequest,execution:{...intentRequest.execution,eventId:"bad id"}},acceptedRequest:intentAcceptedRequest,result:intentResult,runId:intentRunId,runAttempt:intentRunAttempt}),/eventId has an invalid format/);
});

test("commit-intent producer returns no_changes without writing an artifact",()=>{
 const root=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"commit-intent-noop-"));
 const input=path.join(root,"input"),output=path.join(root,"output");
 fs.mkdirSync(input);fs.mkdirSync(output);
 fs.writeFileSync(path.join(input,"request.json"),JSON.stringify(intentRequest));
 fs.writeFileSync(path.join(output,"request.json"),JSON.stringify(intentAcceptedRequest));
 fs.writeFileSync(path.join(output,"result.json"),JSON.stringify({...intentResult,changedPaths:[]}));
 const outcome=require("./create-commit-intent").main({
  AGENT_WORKSPACE_INPUT:input,AGENT_WORKSPACE_OUTPUT:output,GITHUB_RUN_ID:intentRunId,GITHUB_RUN_ATTEMPT:intentRunAttempt
 });
 assert.deepEqual(outcome,{status:"no_changes",changedPaths:[]});
 assert.equal(fs.existsSync(path.join(output,"commit-intent.json")),false);
 fs.rmSync(root,{recursive:true,force:true});
});

test("commit-intent changed paths must be sorted, unique, bounded, and within the write set",()=>{
 assert.throws(()=>makeIntent({changedPaths:["../escape"]}));
 assert.throws(()=>makeIntent({changedPaths:["src/example.js","src/example.js"]}),/duplicate/);
 const second={operation:"write",path:"src/z.js",content:"z"};
 const secondHash=require("node:crypto").createHash("sha256").update("z").digest("hex");
 assert.throws(()=>createCommitIntent({
  request:{...intentRequest,files:[...intentRequest.files,second]},
  acceptedRequest:{...intentAcceptedRequest,files:[...intentAcceptedRequest.files,{operation:"write",path:"src/z.js",sha256:secondHash}]},
  result:{...intentResult,changedPaths:["src/z.js","src/example.js"]},runId:intentRunId,runAttempt:intentRunAttempt
 }),/sorted/);
 assert.throws(()=>makeIntent({changedPaths:["README.md"]}),/outside the exact/);
 assert.throws(()=>makeIntent({changedPaths:Array.from({length:101},(_,i)=>"src/file-"+i+".js")}));
});

test("commit-intent requires positive numeric workflow run and attempt IDs",()=>{
 for(const [runId,runAttempt] of [["","1"],["run-1","1"],[intentRunId,"0"],[intentRunId,"1.5"]]){
  assert.throws(()=>createCommitIntent({request:intentRequest,acceptedRequest:intentAcceptedRequest,result:intentResult,runId,runAttempt}));
 }
});

test("workspace workflow writes commit intent before checkpoint and includes failure outcome",()=>{
 const workflow=fs.readFileSync(path.resolve(__dirname,"../../.github/workflows/agent-workspace.yml"),"utf8");
 assert.ok(workflow.indexOf("id: commit_intent")<workflow.indexOf("id: checkpoint"));
 assert.match(workflow,/COMMIT_INTENT: \$\{\{ steps\.commit_intent\.outcome \}\}/);
 assert.match(workflow,/"\$COMMIT_INTENT"/);
 assert.match(workflow,/GITHUB_RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}/);
});


test("commit-intent producer rejects a tampered accepted file inventory",()=>{
 const tampered={...intentAcceptedRequest,files:[{...intentAcceptedRequest.files[0],sha256:"0".repeat(64)}]};
 assert.throws(()=>createCommitIntent({
  request:intentRequest,acceptedRequest:tampered,result:intentResult,
  runId:intentRunId,runAttempt:intentRunAttempt
 }),/accepted request file inventory/);
});

test("main writes a deterministic commit-intent artifact only for changed output",()=>{
 const root=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"commit-intent-write-"));
 const input=path.join(root,"input"),output=path.join(root,"output");
 fs.mkdirSync(input);fs.mkdirSync(output);
 fs.writeFileSync(path.join(input,"request.json"),JSON.stringify(intentRequest));
 fs.writeFileSync(path.join(output,"request.json"),JSON.stringify(intentAcceptedRequest));
 fs.writeFileSync(path.join(output,"result.json"),JSON.stringify(intentResult));
 const outcome=require("./create-commit-intent").main({
  AGENT_WORKSPACE_INPUT:input,AGENT_WORKSPACE_OUTPUT:output,GITHUB_RUN_ID:intentRunId,GITHUB_RUN_ATTEMPT:intentRunAttempt
 });
 const artifact=JSON.parse(fs.readFileSync(path.join(output,"commit-intent.json"),"utf8"));
 assert.equal(outcome.status,"ready");
 assert.equal(artifact.commitEventId,"commit-"+intentRunId+"-"+intentRunAttempt);
 assert.deepEqual(artifact.changedPaths,["src/example.js"]);
 fs.rmSync(root,{recursive:true,force:true});
});
