"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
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
 const reservation={reservationId,taskId:"issue-508",fencingToken:7,sourceSha,targetBranchSha,branch:"refs/heads/feat/508-writer",writeSet:["scripts/agent-workspace/commit-apply.js"],checkpoint:{sourceSha,checkpointSha:oldSha}};
 const checkpoint={sourceSha,expectedCheckpointSha:oldSha,checkpointSha:newSha};
 const message=["Apply verified workspace patch","","Task-Id: issue-508","Execution-Id: exec-508-1","Event-Id: commit-123-1","Run-Id: 123","Occurred-At: "+occurredAt,"Reservation-Id: "+reservationId,"Fencing-Token: 7","Source-SHA: "+sourceSha,"Target-Branch-SHA: "+targetBranchSha,"Checkpoint-SHA: "+oldSha].join("\n");
 const commit={sha:newSha,parents:[{sha:oldSha}],commit:{message,committer:{name:"Wallet Governance",email:"wallet-governance@users.noreply.github.com",date:occurredAt}},files:[{filename:"scripts/agent-workspace/commit-apply.js"}]};
 const github={rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:commit})}}};
 assert.equal(await action.verifyCheckpointCommit({github,owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),true);
 const advancedReservation={...reservation,checkpoint:{sourceSha,checkpointSha:newSha}};
 assert.equal(await action.verifyCheckpointCommit({github,owner:"Afthen",repo:"wallet-money-tracker",reservation:advancedReservation,checkpoint}),true);
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:oldSha}}})},repos:{getCommit:async()=>({data:commit})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/exact proposed checkpoint/);
 const wrongParent={...commit,parents:[{sha:"f".repeat(64)}]};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:wrongParent})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/direct child/);
 const wrongFiles={...commit,files:[{filename:"package.json"}]};
 await assert.rejects(action.verifyCheckpointCommit({github:{rest:{git:{getRef:async()=>({data:{object:{sha:newSha}}})},repos:{getCommit:async()=>({data:wrongFiles})}}},owner:"Afthen",repo:"wallet-money-tracker",reservation,checkpoint}),/outside the reserved write set/);
});
