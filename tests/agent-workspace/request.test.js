"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {MARKER,validateFilePath,extractIssueRequestText,dispatchPayload,shouldExecuteIssueEdit,parseIssueBody,validateRequest,validateWriteSet,deriveRequestId,assertAuthorizedActor,requiredTaskProfile,assertSufficientTaskProfile}=require("../../scripts/agent-workspace/request");
const taskDefinitions=require("../../scripts/agent-workspace/tasks.json");
const requestSchema=require("../../schemas/agent-workspace/request.v1.schema.json");
const tasks={tasks:{"docs-checks":{},"repository-checks":{},"full-verification":{},"full-ui-verification":{},"ui-quality":{},"browser-inspection":{}}};
const sourceEnv={...process.env,GITHUB_EVENT_NAME:"issues",GITHUB_SHA:"a".repeat(40)};
const base={schemaVersion:1,taskId:"repository-checks",executionProfile:"github-hosted-ephemeral",files:[]};
const validate=(value,maybeTasksOrEnv=tasks,env=sourceEnv)=>validateRequest(value,tasks,maybeTasksOrEnv===tasks?env:maybeTasksOrEnv);

function extractWorkflowJob(source,jobName){
 const jobsStart=source.indexOf("jobs:\n");
 if(jobsStart<0) throw new Error("workflow jobs section missing");
 const marker="  "+jobName+":\n";
 const start=source.indexOf(marker,jobsStart);
 if(start<0) throw new Error("workflow job missing: "+jobName);
 let cursor=start+marker.length;
 while(true){
  const boundary=source.indexOf("\n  ",cursor);
  if(boundary<0) return source.slice(start);
  const next=source[boundary+3];
  if(next!==" "&&next!=="\t"&&next!=="\n") return source.slice(start,boundary+1);
  cursor=boundary+1;
 }
}


test("extracts the raw fenced payload independently of JSON validity for stable retry fingerprints",()=>{
 const f=String.fromCharCode(96).repeat(3),raw="{not valid JSON}";
 const body=MARKER+"\n"+f+"json\n"+raw+"\n"+f;
 assert.equal(extractIssueRequestText(body),raw);
 assert.throws(()=>parseIssueBody(body),SyntaxError);
});

test("metadata-only issue edits are no-ops while corrected request payloads are executable",()=>{
 const f=String.fromCharCode(96).repeat(3);
 const requestBody=MARKER+"\n"+f+"json\n"+JSON.stringify(base)+"\n"+f;
 const metadataEdit=requestBody+"\n<!-- agent-event:v1 -->\n{\"taskId\":\"issue-123\"}\n<!-- /agent-event:v1 -->";
 assert.equal(dispatchPayload(requestBody),JSON.stringify(base));
 assert.equal(shouldExecuteIssueEdit(requestBody,metadataEdit),false);
 const corrected=MARKER+"\n"+f+"json\n"+JSON.stringify({...base,retryReason:"retry after corrected syntax"})+"\n"+f;
 assert.equal(shouldExecuteIssueEdit(requestBody,corrected),true);
 const malformed=MARKER+"\n"+f+"json\n{not valid JSON}\n"+f;
 assert.equal(shouldExecuteIssueEdit(malformed,requestBody),true);
});
test("parses only marked fenced issue requests",()=>{const f=String.fromCharCode(96).repeat(3),body=MARKER+"\n"+f+"json\n"+JSON.stringify(base)+"\n"+f;assert.deepEqual(parseIssueBody(body),base);assert.throws(()=>parseIssueBody("ordinary issue"));assert.throws(()=>parseIssueBody(MARKER+"\nnot json"));});
test("accepts the canonical agent provenance marker before the dispatch marker",()=>{const f=String.fromCharCode(96).repeat(3),body="<!-- authored-by:assistant -->\n"+MARKER+"\n"+f+"json\n"+JSON.stringify(base)+"\n"+f;assert.deepEqual(parseIssueBody(body),base);assert.throws(()=>parseIssueBody("untrusted prefix\n"+MARKER+"\n"+f+"json\n"+JSON.stringify(base)+"\n"+f));});
test("request identity is controller-derived from canonical payload and source SHA",()=>{
 const reordered={files:[],executionProfile:"github-hosted-ephemeral",taskId:"repository-checks",schemaVersion:1};
 const id=deriveRequestId(base,"a".repeat(40));
 assert.match(id,/^req-[a-f0-9]{32}$/);
 assert.equal(id,deriveRequestId(reordered,"a".repeat(40)));
 assert.notEqual(id,deriveRequestId({...base,retryReason:"retry"},"a".repeat(40)));
 assert.notEqual(id,deriveRequestId(base,"b".repeat(40)));
});
test("validates registered tasks and derives source SHA from the event",()=>{assert.equal(validate(base).commitSha,"a".repeat(40));assert.equal(validate(base,{...sourceEnv,GITHUB_SHA:"B".repeat(64)}).commitSha,"b".repeat(64));assert.equal(validate(base,{GITHUB_EVENT_NAME:"workflow_dispatch",COMMIT_SHA:"c".repeat(40)}).commitSha,"c".repeat(40));assert.throws(()=>validate({...base,command:"rm -rf /"}));assert.throws(()=>validate({...base,taskId:"unknown"}));assert.throws(()=>validate({...base,retryReason:"bad\u0001reason"}));assert.throws(()=>validate(base,{...sourceEnv,GITHUB_SHA:"short"}));assert.throws(()=>validate(base,{...sourceEnv,GITHUB_SHA:"b".repeat(63)}));});
test("request schema and task registry expose the same verification profiles",()=>{
 assert.deepEqual(
  [...requestSchema.properties.taskId.enum].sort(),
  Object.keys(taskDefinitions.tasks).sort()
 );
});
test("write-bearing requests require the minimum verification profile for their changed paths",()=>{
 const docs={...base,files:[{operation:"write",path:"docs/agent-workspace.md",content:"updated docs"}]};
 assert.equal(validate({...docs,taskId:"docs-checks"}).taskId,"docs-checks");
 assert.equal(validate({...docs,taskId:"repository-checks"}).taskId,"repository-checks");
 assert.throws(()=>validate({...docs,taskId:"browser-inspection"}),/docs-checks/);

 const tooling={...base,files:[{operation:"write",path:"tests/ci-contract.test.js",content:"test"}]};
 assert.equal(validate({...tooling,taskId:"repository-checks"}).taskId,"repository-checks");
 assert.throws(()=>validate({...tooling,taskId:"docs-checks"}),/repository-checks/);

 const app={...base,taskId:"full-verification",files:[{operation:"write",path:"src/domain.ts",content:"export {}"}]};
 assert.equal(validate(app).taskId,"full-verification");
 assert.throws(()=>validate({...app,taskId:"repository-checks"}),/full-verification/);

 const ui={...base,taskId:"full-ui-verification",files:[{operation:"write",path:"src/view.ts",content:"export {}"}]};
 assert.equal(validate(ui).taskId,"full-ui-verification");
 assert.throws(()=>validate({...ui,taskId:"full-verification"}),/full-ui-verification/);
});
test("profile classification selects the strongest requirement for mixed paths",()=>{
 assert.equal(requiredTaskProfile(["README.md","docs/agent-workspace.md"]),"docs-checks");
 assert.equal(requiredTaskProfile(["tests/ci-contract.test.js","scripts/ci/quiet-command.js"]),"repository-checks");
 assert.equal(requiredTaskProfile(["src/domain.ts"]),"full-verification");
 assert.equal(requiredTaskProfile(["src/view.ts"]),"full-ui-verification");
 assert.equal(requiredTaskProfile(["docs/agent-workspace.md","src/view.ts"]),"full-ui-verification");
 assert.equal(requiredTaskProfile([]),null);
 assert.equal(assertSufficientTaskProfile("full-ui-verification",["src/domain.ts"]), "full-verification");
});
test("restricts both dispatch transports to the repository owner",()=>{assert.doesNotThrow(()=>assertAuthorizedActor("Afthen","afthen"));assert.throws(()=>assertAuthorizedActor("contributor","Afthen"));assert.throws(()=>assertAuthorizedActor("Afthen",null));});
test("rejects traversal, governance/workflow files and generated directories",()=>{for(const p of ["../README.md","/tmp/x","src/../AGENTS.md",".github/workflows/test.yml","AGENTS.md","src/AGENTS.md","CORE_RULES.md","node_modules/x","artifacts/x","unknown/x"])assert.throws(()=>validateFilePath(p));assert.equal(validateFilePath("src/domain.ts"),"src/domain.ts");assert.throws(()=>validateFilePath("service-worker.js"));assert.throws(()=>validateFilePath("js/domain.js"));assert.equal(validateFilePath("js/domain.js",{allowGenerated:true}),"js/domain.js");});
test("bounds file operations and rejects duplicates or oversized content",()=>{const appBase={...base,taskId:"full-verification"};assert.equal(validate({...appBase,files:[{operation:"write",path:"src/a.ts",content:"a"},{operation:"delete",path:"src/b.ts"}]},tasks).files.length,2);assert.throws(()=>validate({...appBase,files:[{operation:"write",path:"src/a.ts",content:"a"},{operation:"delete",path:"src/a.ts"}]},tasks));assert.throws(()=>validate({...appBase,files:[{operation:"write",path:"src/large.ts",content:"x".repeat(48*1024+1)}]},tasks));});

test("public request schema allows only caller-controlled execution options",()=>{
 const schema=JSON.parse(fs.readFileSync(path.join(__dirname,"../../schemas/agent-workspace/request.v1.schema.json"),"utf8"));
 assert.deepEqual(schema.required,["schemaVersion","taskId","executionProfile"]);
 assert.equal(Object.hasOwn(schema.properties,"requestId"),false);
 assert.equal(Object.hasOwn(schema.properties,"commitSha"),false);
 assert.equal(Object.hasOwn(schema.properties,"retryReason"),true);
 const execution=schema.properties.execution;
 assert.equal(execution.additionalProperties,false);
 for(const field of ["agentId","taskId","executionId","eventId","occurredAt","runId"])assert.equal(Object.hasOwn(execution.properties,field),false);
 for(const field of ["iteration","maxIterations","parentExecutionId","parentCheckpointSha256","timeBudgetSeconds","outputBudgetBytes","fileBudget"])assert.equal(Object.hasOwn(execution.properties,field),true);
});
test("request normalizer rejects controller-owned metadata supplied by callers",()=>{
 for(const field of ["requestId","commitSha"])assert.throws(()=>validate({...base,[field]:"caller-value"}),/unknown field/);
 for(const field of ["taskId","executionId","eventId","occurredAt","runId"]){
  assert.throws(()=>validate({...base,execution:{[field]:"caller-value"}},tasks),/generated by the controller/);
 }
 assert.throws(()=>validate({...base,execution:{agentId:"legacy-agent"}},tasks),/agentId is not part/);
});

test("request schema registers the bounded browser-inspection task",()=>{
 const schema=JSON.parse(fs.readFileSync(path.join(__dirname,"../../schemas/agent-workspace/request.v1.schema.json"),"utf8"));
 assert.ok(schema.properties.taskId.enum.includes("browser-inspection"));
});

const { validateScenario, safeMessage, safeUrl, MAX_ACTIONS, MAX_TOTAL_MS, MAX_EVIDENCE_BYTES } = require("../../scripts/agent-workspace/browser-inspector");
const browserScenario = {
 schemaVersion:1,name:"wallet-dashboard-smoke",viewport:{width:390,height:844},actions:[
  {type:"navigate",path:"/"},{type:"waitFor",selector:"#dashboardScreen h1"},
  {type:"assertText",selector:"#dashboardScreen h1",text:"Your money"},{type:"screenshot",name:"wallet-dashboard"}
 ]
};
test("accepts the bounded browser-inspection smoke scenario and publishes its limits",()=>{
 assert.deepEqual(validateScenario(browserScenario),browserScenario);
 assert.equal(MAX_ACTIONS,25);assert.equal(MAX_TOTAL_MS,120000);assert.equal(MAX_EVIDENCE_BYTES,15*1024*1024);
});
test("rejects unknown browser scenario fields and executable actions",()=>{
 assert.throws(()=>validateScenario({...browserScenario,command:"whoami"}));
 assert.throws(()=>validateScenario({...browserScenario,actions:[{type:"evaluate",code:"alert(1)"}]}));
 assert.throws(()=>validateScenario({...browserScenario,actions:[{type:"click",selector:"#x",javascript:"bad"}]}));
});
test("rejects external, protocol-relative, query, fragment, traversal, and malformed navigation",()=>{
 for(const value of ["https://example.com","//example.com","/?token=secret","/#private","/../AGENTS.md","/%2e%2e/AGENTS.md","/%E0%A4%A","/\\\\evil"])
  assert.throws(()=>validateScenario({...browserScenario,actions:[{type:"navigate",path:value}]}),value);
});
test("bounds browser viewport, actions, selectors, timeouts, and screenshot evidence",()=>{
 assert.throws(()=>validateScenario({...browserScenario,viewport:{width:200,height:844}}));
 assert.throws(()=>validateScenario({...browserScenario,actions:Array(MAX_ACTIONS+1).fill({type:"waitFor",selector:"#x"})}));
 assert.throws(()=>validateScenario({...browserScenario,actions:[{type:"waitFor",selector:"#x",timeoutMs:10001}]}));
 assert.throws(()=>validateScenario({...browserScenario,actions:[{type:"waitFor",selector:"x".repeat(257)}]}));
 assert.throws(()=>validateScenario({...browserScenario,actions:[{type:"screenshot",name:"../escape"}]}));
 assert.throws(()=>validateScenario({...browserScenario,actions:Array(6).fill(null).map((_,i)=>({type:"screenshot",name:"shot-"+i}))}));
 assert.throws(()=>validateScenario({...browserScenario,actions:[{type:"screenshot",name:"same"},{type:"screenshot",name:"same"}]}));
});
test("rejects malformed browser input values and unsupported keyboard keys",()=>{
 for(const action of [{type:"fill",selector:"#description",value:42},{type:"assertText",selector:"#heading",text:null},{type:"press",selector:"#input",key:"Control+Alt+Delete;evil"},{type:"click",selector:"x\nbody"}])
  assert.throws(()=>validateScenario({...browserScenario,actions:[action]}));
});

test("redacts query strings and fragments from browser exception diagnostics",()=>{
 assert.equal(safeMessage("page failed at https://example.test/private?token=secret#account"),"page failed at https://example.test/private");
});

test("external request diagnostics expose only the origin, not path or query data",()=>{
 assert.equal(safeUrl("https://outside.example/private/path?token=secret#fragment",{originOnly:true}),"https://outside.example");
});

test("dispatch parser treats marker-like strings inside request content as opaque data",()=>{
 const f=String.fromCharCode(96).repeat(4);
 const embedded=[
  "<!-- agent-task:v1 -->",
  "<!-- agent-event:v1 -->",
  "<!-- agent-workspace:dispatch:v1 -->",
  String.fromCharCode(96).repeat(3)+"json",
  "not a top-level metadata block"
 ].join("\n");
 const request={...base,files:[{operation:"write",path:"src/embedded.ts",content:embedded}]};
 const body="<!-- authored-by:assistant -->\n"+MARKER+"\n"+f+"json\n"+JSON.stringify(request)+"\n"+f+"\n"+
  "quoted example: <!-- agent-task:v1 -->";
 assert.deepEqual(parseIssueBody(body),request);
});



const workspaceWorkflow=fs.readFileSync(path.join(__dirname,"../../.github/workflows/agent-workspace.yml"),"utf8");
test("workspace dispatch accepts only owner-authored issue opens and body edits",()=>{
 assert.ok(workspaceWorkflow.includes("types: [opened, edited]"));
 assert.ok(workspaceWorkflow.includes("github.event.action == 'opened'"));
 assert.ok(workspaceWorkflow.includes("github.event.action == 'edited' && github.event.changes.body != null"));
 assert.ok(workspaceWorkflow.includes("github.event.issue.user.login == github.repository_owner"));
 assert.ok(workspaceWorkflow.includes("startsWith(github.event.issue.title, '[AGENT WORKSPACE]')"));
});

test("issue edits compare old and new request payloads and serialize by issue identity",()=>{
 assert.ok(workspaceWorkflow.includes("group: agent-workspace-${{ github.event.issue.id || github.run_id }}"));
 assert.ok(workspaceWorkflow.includes("PREVIOUS_ISSUE_BODY: ${{ github.event.changes.body.from }}"));
 assert.ok(workspaceWorkflow.includes("shouldExecuteIssueEdit"));
 assert.ok(workspaceWorkflow.includes("steps.dispatch_key.outputs.execute == 'true'"));
 assert.ok(workspaceWorkflow.includes("cancel-in-progress: false"));
 assert.ok(!workspaceWorkflow.includes("actions/cache/restore@"));
 assert.ok(!workspaceWorkflow.includes("actions/cache/save@"));
});

test("metadata-only edits skip execution artifacts while manual dispatch remains supported",()=>{
 assert.ok(workspaceWorkflow.includes("github.event_name == 'workflow_dispatch' || steps.dispatch_key.outcome != 'success' || steps.dispatch_key.outputs.execute == 'true'"));
 assert.ok(workspaceWorkflow.includes("github.event_name == 'workflow_dispatch' || (steps.dispatch_key.outcome == 'success' && steps.dispatch_key.outputs.execute == 'true')"));
 assert.ok(workspaceWorkflow.includes("DISPATCH_KEY: ${{ steps.dispatch_key.outcome }}"));
});

test("workspace execution is read-only and uses ordinary GitHub branch state",()=>{
 const executeJob=extractWorkflowJob(workspaceWorkflow,"execute");
 assert.ok(workspaceWorkflow.includes("permissions:\n  contents: read\n  issues: read"));
 assert.ok(executeJob.includes("permissions:\n      contents: read\n      issues: read"));
 assert.ok(workspaceWorkflow.includes("Resolve the current task branch directly from GitHub"));
 assert.ok(workspaceWorkflow.includes("github.rest.git.getRef"));
 assert.ok(!/reservation|fencing|agent-reservations|agent-leases/i.test(workspaceWorkflow));
 assert.ok(!executeJob.includes("contents: write"));
 assert.ok(!executeJob.includes("issues: write"));
 assert.ok(!workspaceWorkflow.includes("actions: write"));
});

test("workspace lifecycle documentation uses source-native event time",()=>{
 const documentation=fs.readFileSync(path.join(__dirname,"../../docs/agent-workspace.md"),"utf8");
 assert.match(documentation,/Event time is not generated or transported in the request/);
 assert.match(documentation,/source-native GitHub record/);
 assert.doesNotMatch(documentation,/generates a fresh execution ID, event ID, UTC `occurredAt`/);
 assert.doesNotMatch(documentation,/task\/execution\/event correlation, UTC event time/);
 assert.match(documentation,/GitHub\x27s native committer timestamp.*not copied into `agent-event` metadata or commit trailers/);
  assert.match(documentation,/it never commits or pushes changes/);
  assert.match(documentation,/isolated feature branch and opens an ordinary pull request/);
  assert.doesNotMatch(documentation,/agent-commit-apply\.yml/);
  assert.doesNotMatch(documentation,/commit-intent artifact/);
 assert.match(documentation,/No separate reservation registry is consulted/);
 assert.match(documentation,/Legacy result artifacts may still contain `execution\.occurredAt` for compatibility/);
});

test("workspace patch paths must remain inside the task DAG write set",()=>{
 assert.equal(validateWriteSet(["src/app.ts"],["src/"]),true);
 assert.throws(()=>validateWriteSet(["src/app.ts","docs/private.md"],["src/"]),/outside the declared task write set/);
 assert.throws(()=>validateWriteSet(["src/app.ts"],[]),/outside the declared task write set/);
});
