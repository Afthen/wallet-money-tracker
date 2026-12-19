"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {MARKER,validateFilePath,extractIssueRequestText,dispatchPayload,shouldExecuteIssueEdit,parseIssueBody,validateRequest,deriveRequestId,assertAuthorizedActor}=require("../../scripts/agent-workspace/request");
const tasks={tasks:{"repository-checks":{},"ui-quality":{},"browser-inspection":{}}};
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
test("restricts both dispatch transports to the repository owner",()=>{assert.doesNotThrow(()=>assertAuthorizedActor("Afthen","afthen"));assert.throws(()=>assertAuthorizedActor("contributor","Afthen"));assert.throws(()=>assertAuthorizedActor("Afthen",null));});
test("rejects traversal, governance/workflow files and generated directories",()=>{for(const p of ["../README.md","/tmp/x","src/../AGENTS.md",".github/workflows/test.yml","AGENTS.md","src/AGENTS.md","CORE_RULES.md","node_modules/x","artifacts/x","unknown/x"])assert.throws(()=>validateFilePath(p));assert.equal(validateFilePath("src/domain.ts"),"src/domain.ts");assert.throws(()=>validateFilePath("service-worker.js"));assert.throws(()=>validateFilePath("js/domain.js"));assert.equal(validateFilePath("js/domain.js",{allowGenerated:true}),"js/domain.js");});
test("bounds file operations and rejects duplicates or oversized content",()=>{assert.equal(validate({...base,files:[{operation:"write",path:"src/a.ts",content:"a"},{operation:"delete",path:"src/b.ts"}]},tasks).files.length,2);assert.throws(()=>validate({...base,files:[{operation:"write",path:"src/a.ts",content:"a"},{operation:"delete",path:"src/a.ts"}]},tasks));assert.throws(()=>validate({...base,files:[{operation:"write",path:"src/large.ts",content:"x".repeat(48*1024+1)}]},tasks));});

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

test("task execution remains read-only while isolated authority calls receive writer scope",()=>{
 const preflightJob=extractWorkflowJob(workspaceWorkflow,"reservation_preflight");
 const acquireJob=extractWorkflowJob(workspaceWorkflow,"reservation_acquire");
 const executeJob=extractWorkflowJob(workspaceWorkflow,"execute");
 assert.ok(workspaceWorkflow.includes("permissions:\n  contents: read\n  issues: read"));
 assert.ok(preflightJob.includes("permissions:\n      contents: read\n      issues: read"));
 assert.ok(acquireJob.includes("uses: ./.github/workflows/agent-reservation-authority.yml"));
 assert.ok(acquireJob.includes("operation: acquire"));
 assert.ok(!acquireJob.includes("workflow_run_id"));
 assert.ok(acquireJob.includes("permissions:\n      contents: write\n      actions: read\n      issues: read"));
 assert.ok(!workspaceWorkflow.includes("lease_watch"));
 assert.ok(!workspaceWorkflow.includes("operation: renew"));
 assert.ok(!workspaceWorkflow.includes("expiresAt"));
 assert.ok(executeJob.includes("permissions:\n      contents: read\n      issues: read"));
 assert.ok(executeJob.includes("needs: [reservation_preflight, reservation_acquire]"));
 assert.ok(executeJob.includes("needs.reservation_acquire.outputs.acquired"));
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
 assert.match(documentation,/native committer timestamp remains on the commit record and is not copied into trailers/);
 assert.match(documentation,/reservation registry.*distinct internal authority-state transition time/);
 assert.match(documentation,/Legacy result artifacts may still contain `execution\.occurredAt` for compatibility/);
});


// Trusted workspace commit-intent contract tests (kept in the registered test entrypoint).
const { createCommitIntent, main } = require("../../scripts/agent-workspace/create-commit-intent");

const runId = "123456789";
const runAttempt = "2";
const request = {
  schemaVersion: 1,
  requestId: "req-0123456789abcdef0123456789abcdef",
  taskId: "repository-checks",
  executionProfile: "github-hosted-ephemeral",
  sourceSha: "a".repeat(40),
  commitSha: "b".repeat(40),
  execution: { taskId: "repository-checks", executionId: "exec-123", eventId: "evt-123", runId }
};
const acceptedRequest = {
  schemaVersion: 1,
  status: "accepted",
  requestId: request.requestId,
  taskId: request.taskId,
  executionProfile: request.executionProfile,
  sourceSha: request.sourceSha,
  commitSha: request.commitSha,
  execution: request.execution,
  files: [{ operation: "write", path: "src/example.js", sha256: require("node:crypto").createHash("sha256").update("example").digest("hex") }]
};
const normalized = {
  ...request,
  files: [{ operation: "write", path: "src/example.js", content: "example" }]
};
const result = {
  schemaVersion: 1,
  status: "success",
  requestId: request.requestId,
  taskId: request.taskId,
  executionProfile: request.executionProfile,
  execution: request.execution,
  requestedCommitSha: request.commitSha,
  checkedOutCommitSha: request.commitSha,
  changedPaths: ["src/example.js"]
};
const make = (overrides = {}) => createCommitIntent({
  request: normalized,
  acceptedRequest,
  result: { ...result, ...overrides },
  runId,
  runAttempt
});

test("creates deterministic intent only from matching accepted request and successful result", () => {
  const intent = make();
  assert.equal(intent.status, "ready");
  assert.equal(intent.runId, runId);
  assert.equal(intent.runAttempt, runAttempt);
  assert.equal(intent.requestId, request.requestId);
  assert.equal(intent.executionId, request.execution.executionId);
  assert.equal(intent.sourceEventId, request.execution.eventId);
  assert.equal(intent.commitEventId, "commit-" + runId + "-" + runAttempt);
  assert.deepEqual(intent.changedPaths, ["src/example.js"]);
});

test("returns no_changes without manufacturing a commit intent", () => {
  const intent = make({ changedPaths: [] });
  assert.deepEqual(intent, { status: "no_changes", changedPaths: [] });
});

test("rejects a missing or unaccepted output request envelope", () => {
  assert.throws(() => createCommitIntent({ request: normalized, acceptedRequest: { ...acceptedRequest, status: "rejected" }, result, runId, runAttempt }), /accepted output envelope/);
});

test("rejects request, task, execution, run, and checkout identity mismatches", () => {
  assert.throws(() => createCommitIntent({ request: normalized, acceptedRequest: { ...acceptedRequest, requestId: "other" }, result, runId, runAttempt }), /exact normalized request identity/);
  assert.throws(() => make({ taskId: "other" }), /exact normalized request identity/);
  assert.throws(() => make({ checkedOutCommitSha: "c".repeat(40) }), /exact normalized request identity/);
  assert.throws(() => createCommitIntent({ request: { ...normalized, execution: { ...request.execution, runId: "999" } }, acceptedRequest, result, runId, runAttempt }), /owning workflow run/);
  assert.throws(() => createCommitIntent({ request: { ...normalized, execution: { ...request.execution, eventId: "bad id" } }, acceptedRequest, result, runId, runAttempt }), /eventId has an invalid format/);
  assert.throws(() => createCommitIntent({ request: normalized, acceptedRequest, result: { ...result, status: "failure" }, runId, runAttempt }), /successful execution result/);
});

test("rejects malformed, duplicate, unsorted, and out-of-write-set changed paths", () => {
  assert.throws(() => make({ changedPaths: ["../escape"] }));
  assert.throws(() => make({ changedPaths: ["src/example.js", "src/example.js"] }), /duplicate/);
  const second = { operation: "write", path: "src/z.js", content: "z" };
  const secondHash = require("node:crypto").createHash("sha256").update("z").digest("hex");
  assert.throws(() => createCommitIntent({ request: { ...normalized, files: [...normalized.files, second] }, acceptedRequest: { ...acceptedRequest, files: [...acceptedRequest.files, { operation: "write", path: "src/z.js", sha256: secondHash }] }, result: { ...result, changedPaths: ["src/z.js", "src/example.js"] }, runId, runAttempt }), /sorted/);
  assert.throws(() => make({ changedPaths: ["README.md"] }), /outside the exact/);
});

test("requires exact numeric workflow run and attempt identifiers", () => {
  for (const [badRun, badAttempt] of [["", "1"], ["run-1", "1"], [runId, "0"], [runId, "1.5"]]) {
    assert.throws(() => createCommitIntent({ request: normalized, acceptedRequest, result, runId: badRun, runAttempt: badAttempt }));
  }
});

test("writes intent only for changed paths and reads the accepted envelope from output", () => {
  const root = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "commit-intent-"));
  const input = path.join(root, "input");
  const output = path.join(root, "output");
  fs.mkdirSync(input);
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(input, "request.json"), JSON.stringify(normalized));
  fs.writeFileSync(path.join(output, "request.json"), JSON.stringify(acceptedRequest));
  fs.writeFileSync(path.join(output, "result.json"), JSON.stringify(result));
  const intent = main({ AGENT_WORKSPACE_INPUT: input, AGENT_WORKSPACE_OUTPUT: output, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: runAttempt });
  assert.equal(intent.status, "ready");
  assert.ok(fs.existsSync(path.join(output, "commit-intent.json")));
  fs.rmSync(path.join(output, "commit-intent.json"));
  fs.writeFileSync(path.join(output, "result.json"), JSON.stringify({ ...result, changedPaths: [] }));
  const noChanges = main({ AGENT_WORKSPACE_INPUT: input, AGENT_WORKSPACE_OUTPUT: output, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: runAttempt });
  assert.equal(noChanges.status, "no_changes");
  assert.equal(fs.existsSync(path.join(output, "commit-intent.json")), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("workflow creates intent before checkpoint and includes its outcome in the failure gate", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../../.github/workflows/agent-workspace.yml"), "utf8");
  assert.ok(workflow.indexOf("id: commit_intent") < workflow.indexOf("id: checkpoint"));
  assert.match(workflow, /COMMIT_INTENT: \$\{\{ steps\.commit_intent\.outcome \}\}/);
  assert.match(workflow, /"\$COMMIT_INTENT"/);
  assert.match(workflow, /GITHUB_RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}/);
});
