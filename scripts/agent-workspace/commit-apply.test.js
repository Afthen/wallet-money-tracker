"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path"),crypto=require("node:crypto");
const reservation=require("../agent-reservation-registry");
const {buildCommitPlan,verifyCreatedCommit,assertCheckpointAdvanceAllowed,parsePatchPaths}=require("./commit-apply");
const {parseCommit}=require("./commit-apply-runner");
const {execFileSync}=require("node:child_process");
const schema=require("../../schemas/agent-workspace/commit-apply.v1.schema.json");
const sourceSha="c7491fdd6c1b1c7f0826af1abaebbafe465979ac255204b6abcda0be329d827b";
const targetSha="d356c145c5d53792fc9634defed572808dd95561d49492686ec8be41b599e429";
const branch="refs/heads/feat/508-commit-apply-core",paths=["js/example.js","src/example.ts"],sharedResources=["workspace artifact integrity manifest"];
const commitTimestamp="2026-12-16T09:29:00.000Z",commitEventId="evt-537-commit-test",expectedTreeSha="c".repeat(64),now="2026-12-16T09:30:00.000Z";
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"commit-apply-")),archivePath=path.join(root,"artifact.zip");
 fs.writeFileSync(archivePath,"synthetic archive bytes");
 const archiveDigest="sha256:"+crypto.createHash("sha256").update(fs.readFileSync(archivePath)).digest("hex"),directory=path.join(root,"extracted");fs.mkdirSync(directory);
 const execution={taskId:"repository-checks",executionId:"exec-537-test",eventId:"evt-537-test",occurredAt:"2026-12-16T09:00:00Z",runId:"12345",iteration:1,maxIterations:5};
 const request={schemaVersion:1,status:"accepted",requestId:"req-537-test",taskId:"repository-checks",sourceSha,commitSha:targetSha,execution,files:paths.map(file=>({operation:"write",path:file,sha256:"0".repeat(64)}))};
 const patch=paths.map(file=>"diff --git a/"+file+" b/"+file+"\nnew file mode 100644\n--- /dev/null\n+++ b/"+file+"\n@@ -0,0 +1 @@\n+test\n").join("");
 fs.writeFileSync(path.join(directory,"workspace.patch"),patch);fs.writeFileSync(path.join(directory,"request.json"),JSON.stringify(request,null,2)+"\n");
 const result={schemaVersion:1,status:"success",requestId:request.requestId,taskId:request.taskId,requestedCommitSha:targetSha,checkedOutCommitSha:targetSha,execution,changedPaths:paths,errors:[],commands:[]};
 fs.writeFileSync(path.join(directory,"result.json"),JSON.stringify(result,null,2)+"\n");
 const resultBytes=fs.readFileSync(path.join(directory,"result.json")),checkpoint={schemaVersion:1,status:"success",requestId:request.requestId,taskId:request.taskId,requestedCommitSha:targetSha,checkedOutCommitSha:targetSha,execution,result:{path:"result.json",size:resultBytes.length,sha256:crypto.createHash("sha256").update(resultBytes).digest("hex")}};
 fs.writeFileSync(path.join(directory,"checkpoint.json"),JSON.stringify(checkpoint,null,2)+"\n");
 const entries=["checkpoint.json","request.json","result.json","workspace.patch"].sort().map(name=>{const bytes=fs.readFileSync(path.join(directory,name));return{path:name,size:bytes.length,sha256:crypto.createHash("sha256").update(bytes).digest("hex")};});
 fs.writeFileSync(path.join(directory,"SHA256SUMS.json"),JSON.stringify({schemaVersion:1,algorithm:"sha256",files:entries},null,2)+"\n");
 const normalized=reservation.normalizeRequest({taskId:"issue-537",ownerId:"afthen",branch,sourceSha,targetBranchSha:targetSha,writeSet:paths,sharedResources});
 const acquired=reservation.acquire(reservation.createEmptyRegistry(now),normalized,{now,checkpoint:{sourceSha,checkpointSha:targetSha}});
 const task={issue:537,issueState:"open",readiness:"active",branch,writeSet:paths,sharedResources,checkpoint:{branch,base:sourceSha}};
 const input={task,reservationRegistry:acquired.registry,reservationId:acquired.reservation.reservationId,fencingToken:acquired.reservation.fencingToken,targetRef:{ref:branch,sha:targetSha},artifactDirectory:directory,archivePath,expectedArchiveSha256:archiveDigest,commitEventId,expectedTreeSha};
 return{root,directory,archivePath,archiveDigest,request,result,checkpoint,patch,reservationEntry:acquired.reservation,registry:acquired.registry,task,input};
}
test("builds a commit plan only from an intact artifact bound to the durable task reservation",async()=>{
 const f=fixture(),plan=await buildCommitPlan(f.input);
 assert.equal(plan.action,"apply");assert.equal(plan.parentSha,targetSha);assert.equal(plan.expectedHeadSha,targetSha);assert.equal(plan.sourceSha,sourceSha);assert.equal(plan.targetBranchSha,targetSha);assert.equal(plan.checkpointSha,targetSha);
 assert.deepEqual(plan.paths,paths);assert.equal(plan.identity.taskId,"issue-537");assert.equal(plan.identity.reservationId,f.reservationEntry.reservationId);assert.equal(plan.identity.fencingToken,f.reservationEntry.fencingToken);
 assert.equal(plan.identity.eventId,commitEventId);assert.notEqual(plan.identity.eventId,f.request.execution.eventId);assert.equal(plan.expectedTreeSha,expectedTreeSha);assert.equal(plan.updateStrategy,"exact-old-sha");
 assert.match(plan.message,/Reservation-Id: reservation-/);assert.match(plan.message,/Checkpoint-SHA: /);assert.match(plan.message,/Occurred-At: 2026-12-16T09:29:00\.000Z/);
});
test("rejects missing or changed durable reservation identity and checkpoint",async()=>{
 for(const mutate of [
  f=>{f.input.reservationId="reservation-"+"f".repeat(32);},
  f=>{f.input.fencingToken+=1;},
  f=>{f.input.targetRef.sha=sourceSha;},
  f=>{f.input.reservationRegistry.reservations[0].checkpoint.checkpointSha=sourceSha;}
 ]){const f=fixture();mutate(f);await assert.rejects(buildCommitPlan(f.input));}
});
test("rejects wrong branch, write set, readiness, or issue state",async()=>{
 for(const mutate of [
  f=>{f.task.branch="refs/heads/other";f.task.checkpoint.branch="refs/heads/other";},
  f=>{f.task.writeSet=["src/example.ts"];},
  f=>{f.task.branch="refs/heads/main";f.task.checkpoint.branch="refs/heads/main";},
  f=>{f.task.branch="refs/heads/agent-reservations";f.task.checkpoint.branch="refs/heads/agent-reservations";},
  f=>{f.task.readiness="queued";},
  f=>{f.task.issueState="closed";}
 ]){const f=fixture();mutate(f);await assert.rejects(buildCommitPlan(f.input));}
});
test("rejects patch paths outside the reserved write set and failed artifacts",async()=>{
 const expanded=fixture();fs.appendFileSync(path.join(expanded.directory,"workspace.patch"),"diff --git a/package.json b/package.json\nnew file mode 100644\n");
 const patchBytes=fs.readFileSync(path.join(expanded.directory,"workspace.patch")),manifestPath=path.join(expanded.directory,"SHA256SUMS.json"),manifest=JSON.parse(fs.readFileSync(manifestPath,"utf8"));
 const entry=manifest.files.find(item=>item.path==="workspace.patch");entry.size=patchBytes.length;entry.sha256=crypto.createHash("sha256").update(patchBytes).digest("hex");fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+"\n");
 await assert.rejects(buildCommitPlan(expanded.input),/changedPaths|reserved write set/);
 const failed=fixture(),result=JSON.parse(fs.readFileSync(path.join(failed.directory,"result.json"),"utf8"));result.status="failure";fs.writeFileSync(path.join(failed.directory,"result.json"),JSON.stringify(result,null,2)+"\n");await assert.rejects(buildCommitPlan(failed.input));
});
test("verifies exact created commit parent, paths, committer date, and durable trailers",async()=>{
 const f=fixture(),plan=await buildCommitPlan(f.input),commit={branch,sha:"a".repeat(64),parentShas:[targetSha],paths,treeSha:expectedTreeSha,committerDate:commitTimestamp,message:plan.message};
 assert.equal(verifyCreatedCommit({...plan,expectedCommitSha:commit.sha},commit),true);
 assert.throws(()=>verifyCreatedCommit({...plan,expectedCommitSha:commit.sha},{...commit,committerDate:"not-a-time"}),/timestamp/);
 assert.throws(()=>verifyCreatedCommit({...plan,expectedCommitSha:commit.sha},{...commit,message:commit.message.replace("Fencing-Token: 1","Fencing-Token: 2")}),/durable reservation/);
});
test("recognizes only an exact already-applied Event-Id retry on the recorded checkpoint parent",async()=>{
 const f=fixture(),plan=await buildCommitPlan(f.input),existing={eventId:commitEventId,branch,sha:"b".repeat(64),parentSha:targetSha,treeSha:expectedTreeSha,paths,committerDate:commitTimestamp,message:plan.message};
 f.input.existingCommit=existing;f.input.targetRef.sha=existing.sha;
 const retry=await buildCommitPlan(f.input);assert.equal(retry.action,"already-applied");assert.equal(retry.commitSha,existing.sha);assert.equal(retry.identity.eventId,commitEventId);
 f.input.existingCommit={...existing,paths:["src/example.ts"]};await assert.rejects(buildCommitPlan(f.input),/differs/);
});
test("checkpoint advancement requires a successful writer, exact new branch head, and fencing token",()=>{
 assert.equal(assertCheckpointAdvanceAllowed({writerStatus:"completed",writerConclusion:"success",expectedCheckpointSha:targetSha,branchHeadSha:"b".repeat(64),commitSha:"b".repeat(64),fencingToken:41}),true);
 assert.throws(()=>assertCheckpointAdvanceAllowed({writerStatus:"completed",writerConclusion:"failure",expectedCheckpointSha:targetSha,branchHeadSha:"b".repeat(64),commitSha:"b".repeat(64),fencingToken:41}));
 assert.throws(()=>assertCheckpointAdvanceAllowed({writerStatus:"completed",writerConclusion:"success",expectedCheckpointSha:targetSha,branchHeadSha:"c".repeat(64),commitSha:"b".repeat(64),fencingToken:41}));
 assert.throws(()=>assertCheckpointAdvanceAllowed({writerStatus:"completed",writerConclusion:"success",expectedCheckpointSha:targetSha,branchHeadSha:"b".repeat(64),commitSha:"b".repeat(64),fencingToken:0}));
});
test("rejects non-canonical and duplicate patch paths",()=>{assert.throws(()=>parsePatchPaths("diff --git a/src/../secret b/src/../secret\n"));assert.throws(()=>parsePatchPaths("diff --git a/src/x b/src/x\ndiff --git a/src/x b/src/x\n"));});
test("commit-apply schema requires reservation and checkpoint fields",()=>{
 const apply=schema.allOf.find(rule=>rule.if?.properties?.action?.const==="apply"),already=schema.allOf.find(rule=>rule.if?.properties?.action?.const==="already-applied");assert.ok(apply&&already);
 for(const field of ["parentSha","sourceSha","targetBranchSha","checkpointSha","reservationId","fencingToken","expectedHeadSha","expectedTreeSha","paths","patch","message","updateStrategy"])assert.ok(apply.then.required.includes(field),field);
 for(const field of ["commitSha","eventId","treeSha","reservationId","fencingToken","checkpointSha"])assert.ok(already.then.required.includes(field),field);
 assert.equal(schema.properties.patch.type,"string");\n assert.equal(Object.hasOwn(schema.properties,"commitTimestamp"),false);
});
test("resource-only reservations cannot authorize a commit without a write set",async()=>{
 const request=reservation.normalizeRequest({taskId:"issue-537",ownerId:"afthen",branch:"feat/logical-resource",sourceSha,targetBranchSha:targetSha,writeSet:[],sharedResources:["commit-audit"]});
 const acquired=reservation.acquire(reservation.createEmptyRegistry(now),request,{now,checkpoint:{sourceSha,checkpointSha:targetSha}});
 const f=fixture();f.input.reservationRegistry=acquired.registry;f.input.reservationId=acquired.reservation.reservationId;f.input.fencingToken=acquired.reservation.fencingToken;f.input.task={...f.input.task,writeSet:[],sharedResources:["commit-audit"],branch:"refs/heads/feat/logical-resource",checkpoint:{branch:"refs/heads/feat/logical-resource",base:sourceSha}};f.input.targetRef={ref:f.input.task.branch,sha:targetSha};
 await assert.rejects(buildCommitPlan(f.input),/non-empty reserved write set/);
});
test("commit writer inspects the actual created Git commit",()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),"commit-inspection-")),workspace=path.join(root,"workspace");fs.mkdirSync(workspace);
 const git=args=>execFileSync("git",args,{cwd:workspace,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
 git(["init","--object-format=sha256","-b","feat/commit-inspection"]);git(["config","user.name","Wallet Test"]);git(["config","user.email","wallet-test@example.invalid"]);fs.writeFileSync(path.join(workspace,"tracked.txt"),"verified\n");git(["add","tracked.txt"]);git(["commit","-m","synthetic writer commit"]);
 const shaValue=git(["rev-parse","HEAD"]),parsed=parseCommit(workspace,shaValue);assert.equal(parsed.sha,shaValue);assert.equal(parsed.branch,"refs/heads/feat/commit-inspection");assert.equal(parsed.parentShas.length,0);assert.equal(parsed.paths[0],"tracked.txt");assert.match(parsed.committerDate,/^\d{4}-\d{2}-\d{2}T/);assert.match(parsed.message,/synthetic writer commit/);
});
