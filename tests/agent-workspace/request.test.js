"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {MARKER,validateFilePath,parseIssueBody,validateRequest,assertAuthorizedActor}=require("../../scripts/agent-workspace/request");
const tasks={tasks:{"repository-checks":{},"ui-quality":{}}};
const base={schemaVersion:1,requestId:"issue-123",taskId:"repository-checks",executionProfile:"github-hosted-ephemeral",commitSha:"a".repeat(40),files:[]};
test("parses only marked fenced issue requests",()=>{const f=String.fromCharCode(96).repeat(3),body=MARKER+"\n"+f+"json\n"+JSON.stringify(base)+"\n"+f;assert.deepEqual(parseIssueBody(body),base);assert.throws(()=>parseIssueBody("ordinary issue"));assert.throws(()=>parseIssueBody(MARKER+"\nnot json"));});
test("accepts the canonical agent provenance marker before the dispatch marker",()=>{const f=String.fromCharCode(96).repeat(3),body="<!-- authored-by:assistant -->\n"+MARKER+"\n"+f+"json\n"+JSON.stringify(base)+"\n"+f;assert.deepEqual(parseIssueBody(body),base);assert.throws(()=>parseIssueBody("untrusted prefix\n"+MARKER+"\n"+f+"json\n"+JSON.stringify(base)+"\n"+f));});
test("validates exact fields, registered tasks and commit SHA",()=>{assert.equal(validateRequest(base,tasks).commitSha,"a".repeat(40));assert.equal(validateRequest({...base,commitSha:"B".repeat(64)},tasks).commitSha,"b".repeat(64));assert.throws(()=>validateRequest({...base,command:"rm -rf /"},tasks));assert.throws(()=>validateRequest({...base,taskId:"unknown"},tasks));assert.throws(()=>validateRequest({...base,commitSha:"short"},tasks));assert.throws(()=>validateRequest({...base,commitSha:"b".repeat(63)},tasks));});
test("restricts both dispatch transports to the repository owner",()=>{assert.doesNotThrow(()=>assertAuthorizedActor("Afthen","afthen"));assert.throws(()=>assertAuthorizedActor("contributor","Afthen"));assert.throws(()=>assertAuthorizedActor("Afthen",null));});
test("rejects traversal, governance/workflow files and generated directories",()=>{for(const p of ["../README.md","/tmp/x","src/../AGENTS.md",".github/workflows/test.yml","AGENTS.md","src/AGENTS.md","CORE_RULES.md","node_modules/x","artifacts/x","unknown/x"])assert.throws(()=>validateFilePath(p));assert.equal(validateFilePath("src/domain.ts"),"src/domain.ts");assert.throws(()=>validateFilePath("service-worker.js"));assert.throws(()=>validateFilePath("js/domain.js"));assert.equal(validateFilePath("js/domain.js",{allowGenerated:true}),"js/domain.js");});
test("bounds file operations and rejects duplicates or oversized content",()=>{assert.equal(validateRequest({...base,files:[{operation:"write",path:"src/a.ts",content:"a"},{operation:"delete",path:"src/b.ts"}]},tasks).files.length,2);assert.throws(()=>validateRequest({...base,files:[{operation:"write",path:"src/a.ts",content:"a"},{operation:"delete",path:"src/a.ts"}]},tasks));assert.throws(()=>validateRequest({...base,files:[{operation:"write",path:"src/large.ts",content:"x".repeat(48*1024+1)}]},tasks));});

test("public request schema allows only caller-controlled execution options",()=>{
 const schema=JSON.parse(fs.readFileSync(path.join(__dirname,"../../schemas/agent-workspace/request.v1.schema.json"),"utf8"));
 const execution=schema.properties.execution;
 assert.equal(execution.additionalProperties,false);
 for(const field of ["agentId","taskId","executionId","eventId","occurredAt","runId"])assert.equal(Object.hasOwn(execution.properties,field),false);
 for(const field of ["iteration","maxIterations","parentExecutionId","parentCheckpointSha256","timeBudgetSeconds","outputBudgetBytes","fileBudget"])assert.equal(Object.hasOwn(execution.properties,field),true);
});
test("request normalizer rejects controller-owned metadata supplied by callers",()=>{
 for(const field of ["taskId","executionId","eventId","occurredAt","runId"]){
  assert.throws(()=>validateRequest({...base,execution:{[field]:"caller-value"}},tasks),/controller-owned/);
 }
 assert.throws(()=>validateRequest({...base,execution:{agentId:"legacy-agent"}},tasks),/agentId is not part/);
});
