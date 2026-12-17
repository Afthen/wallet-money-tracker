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
