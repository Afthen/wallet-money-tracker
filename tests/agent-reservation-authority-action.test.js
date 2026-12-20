"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const action=require("../scripts/agent-reservation-authority-action");
test("authority action accepts only trusted main owner invocations",async()=>{
 const base={github:{},core:{},inputs:{operation:"acquire"}};
 await assert.rejects(action.run({...base,context:{repo:{owner:"afthen",repo:"wallet"},ref:"refs/heads/feature",actor:"afthen"}}),/trusted main/);
 await assert.rejects(action.run({...base,context:{repo:{owner:"afthen",repo:"wallet"},ref:"refs/heads/main",actor:"someone-else"}}),/trusted main/);
});
test("authority action rejects unsupported transitions before touching GitHub",async()=>{
 await assert.rejects(action.run({github:{},core:{},context:{repo:{owner:"afthen",repo:"wallet"},ref:"refs/heads/main",actor:"afthen"},inputs:{operation:"watch"}}),/unsupported durable reservation operation/);
});
test("authority action parses bounded transition payloads as JSON",()=>{
 assert.deepEqual(action.parseJson('{"sourceSha":"abc"}',"request_json"),{sourceSha:"abc"});
 assert.throws(()=>action.parseJson("not-json","request_json"),/valid JSON/);
 assert.throws(()=>action.parseJson("","request_json"),/required/);
});


test("checkpoint advancement verifies the exact direct-child branch commit and reserved write set",async()=>{
 const oldSha="a".repeat(64),newSha="b".repeat(64),sourceSha="c".repeat(64),targetBranchSha="d".repeat(64),reservationId="reservation-"+"e".repeat(32),occurredAt="2026-12-16T14:00:00.000Z";
 const reservation={reservationId,taskId:"issue-508",fencingToken:7,sourceSha,targetBranchSha,branch:"refs/heads/feat/508-writer",writeSet:["scripts/agent-workspace/execute.js"],checkpoint:{sourceSha,checkpointSha:oldSha}};
 const checkpoint={sourceSha,expectedCheckpointSha:oldSha,checkpointSha:newSha};
 const message=["Apply verified workspace patch","","Task-Id: issue-508","Execution-Id: exec-508-1","Event-Id: commit-123-1","Run-Id: 123","Reservation-Id: "+reservationId,"Fencing-Token: 7","Source-SHA: "+sourceSha,"Target-Branch-SHA: "+targetBranchSha,"Checkpoint-SHA: "+oldSha].join("\n");
 const commit={sha:newSha,parents:[{sha:oldSha}],commit:{message,committer:{name:"Wallet Governance",email:"wallet-governance@users.noreply.github.com",date:occurredAt}},files:[{filename:"scripts/agent-workspace/execute.js"}]};
 const github={rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:commit})}}};
 assert.equal(await action.verifyCheckpointCommit({github,owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),true);
 const ownerCommit={...commit,author:{login:"Afthen",id:167003761},committer:{login:"Afthen",id:167003761},
  commit:{...commit.commit,committer:{name:"Afthen",email:"167003761+Afthen@users.noreply.github.com",date:occurredAt}}};
 const ownerGithub={rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:ownerCommit})}}};
 assert.equal(await action.verifyCheckpointCommit({github:ownerGithub,owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),true);
 const secondsOnlyOwnerCommit={...ownerCommit,commit:{...ownerCommit.commit,committer:{name:"Afthen",email:"167003761+Afthen@users.noreply.github.com",date:"2026-12-20T10:49:07Z"}}};
 const secondsOnlyGithub={rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:secondsOnlyOwnerCommit})}}};
 assert.equal(await action.verifyCheckpointCommit({github:secondsOnlyGithub,owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),true);
 const offsetDate={...secondsOnlyOwnerCommit,commit:{...secondsOnlyOwnerCommit.commit,committer:{...secondsOnlyOwnerCommit.commit.committer,date:"2026-12-20T10:49:07+00:00"}}};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:offsetDate})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/native committer timestamp is invalid/);
 const impossibleDate={...secondsOnlyOwnerCommit,commit:{...secondsOnlyOwnerCommit.commit,committer:{...secondsOnlyOwnerCommit.commit.committer,date:"2026-02-30T10:49:07Z"}}};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:impossibleDate})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/native committer timestamp is invalid/);

 const nonOwnerCommit={...ownerCommit,author:{login:"not-afthen",id:123},committer:{login:"Afthen",id:167003761}};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:nonOwnerCommit})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/Wallet Governance or the exact repository owner/);
 const mismatchedEmail={...ownerCommit,commit:{...ownerCommit.commit,committer:{name:"Afthen",email:"afthen@example.com",date:occurredAt}}};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:mismatchedEmail})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/Wallet Governance or the exact repository owner/);
 const mismatchedName={...ownerCommit,commit:{...ownerCommit.commit,committer:{name:"Not Afthen",email:"167003761+Afthen@users.noreply.github.com",date:occurredAt}}};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:mismatchedName})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/Wallet Governance or the exact repository owner/);
 const mismatchedOwnerId={...ownerCommit,author:{login:"Afthen",id:999}};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:mismatchedOwnerId})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/Wallet Governance or the exact repository owner/);

 const nonOwnerCommitter={...ownerCommit,committer:{login:"not-afthen",id:123}};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:nonOwnerCommitter})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/Wallet Governance or the exact repository owner/);

 const advancedReservation={...reservation,checkpoint:{sourceSha,checkpointSha:newSha}};
 assert.equal(await action.verifyCheckpointCommit({github,owner:"Afthen",repo:"wallet-money-tracker",reservation:advancedReservation,checkpoint}),true);
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:oldSha}}})},repos:{getCommit:async()=>({data:commit})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/exact proposed checkpoint/);
 const wrongParent={...commit,parents:[{sha:"f".repeat(64)}]};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:wrongParent})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/direct child/);
 const wrongFiles={...commit,files:[{filename:"package.json"}]};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:wrongFiles})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/outside the reserved write set/);
});


test("owner comment commands decode bounded base64url JSON and map release inputs",()=>{
 const payload={operation:"release",reservation_id:"reservation-"+"a".repeat(32),fencing_token:13,expected_checkpoint_sha:"b".repeat(64),disposition:"abandoned"};
 const encoded=Buffer.from(JSON.stringify(payload)).toString("base64url");
 assert.deepEqual(action.parseOwnerCommand("/reservation-authority "+encoded),{
  operation:"release",reservation_id:payload.reservation_id,fencing_token:"13",
  expected_checkpoint_sha:payload.expected_checkpoint_sha,disposition:"abandoned"
 });
 assert.equal(action.parseOwnerCommand("ordinary comment"),null);
 assert.throws(()=>action.parseOwnerCommand("/reservation-authority !!!"),/exact single-line command format/);
 assert.throws(()=>action.parseOwnerCommand("/reservation-authority AAAA"),/valid base64url JSON/);
 assert.throws(()=>action.parseOwnerCommand("/reservation-authority "+Buffer.from(JSON.stringify({...payload,unexpected:true})).toString("base64url")),/field not allowed for this operation/);
 assert.throws(()=>action.parseOwnerCommand("/reservation-authority "+Buffer.from(JSON.stringify({...payload,fencing_token:0})).toString("base64url")),/positive integer/);
});

test("owner comment commands support exact acquire and resume payload shapes",()=>{
 const request={taskId:"issue-180",ownerId:"wallet-governance",branch:"feat/180-ux-interaction-cost",sourceSha:"a".repeat(64),targetBranchSha:"a".repeat(64),writeSet:["index.html"]};
 const checkpoint={sourceSha:"a".repeat(64),checkpointSha:"a".repeat(64)};
 const acquire=action.parseOwnerCommand("/reservation-authority "+Buffer.from(JSON.stringify({operation:"acquire",request,checkpoint})).toString("base64url"));
 assert.equal(acquire.operation,"acquire");
 assert.deepEqual(JSON.parse(acquire.request_json),request);
 assert.deepEqual(JSON.parse(acquire.checkpoint_json),checkpoint);
 const resume=action.parseOwnerCommand("/reservation-authority "+Buffer.from(JSON.stringify({
  operation:"resume",reservation_id:"reservation-"+"c".repeat(32),fencing_token:4,checkpoint
 })).toString("base64url"));
 assert.equal(resume.operation,"resume");
 assert.deepEqual(JSON.parse(resume.checkpoint_json),checkpoint);
});


test("reservation comment trigger is owner-only and scoped to issue 180",()=>{
 const workflow=fs.readFileSync(require.resolve("../.github/workflows/agent-reservation-authority.yml"),"utf8");
 assert.ok(workflow.includes("issue_comment:"));
 assert.ok(workflow.includes("github.ref == 'refs/heads/main' && github.actor == github.repository_owner"));
 assert.ok(workflow.includes("github.event.issue.number == 180"));
 assert.ok(workflow.includes("github.event.issue.pull_request == null"));
 assert.ok(workflow.includes("startsWith(github.event.comment.body, '/reservation-authority ')"));
});


test("trusted workspace is the only issue-event reusable reservation caller",()=>{
 const authority=fs.readFileSync(require.resolve("../.github/workflows/agent-reservation-authority.yml"),"utf8");
 const workspace=fs.readFileSync(require.resolve("../.github/workflows/agent-workspace.yml"),"utf8");
 assert.match(authority,/trusted_caller:\s*\n\s*required: false\n\s*type: string/);
 assert.ok(authority.includes("inputs.trusted_caller == 'agent-workspace'"));
 assert.ok(authority.includes("github.event_name == 'issues'"));
 assert.ok(authority.includes("github.event.issue.user.login == github.repository_owner"));
 assert.ok(authority.includes("startsWith(github.event.issue.title, '[AGENT WORKSPACE]')"));
 assert.ok(workspace.includes("trusted_caller: agent-workspace"));
});
