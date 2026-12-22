const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const { extractTopLevelMarkedBlock, extractMarkedContent, extractFencedCode, scanIssueReferences, parseKnownTrailers, isHexSha, isSha256Digest, isValidIdentifier, isTaskProfileId, isDecimalInteger } = require("../scripts/structured-text");
const {metadataFromIssue,validateTaskGraph,pathsOverlap,buildTaskQueue}=require("../scripts/validate-agent-task-graph");
const {buildTaskGraphSnapshot}=require("../scripts/github-task-snapshot");
const {CACHE_SCHEMA_VERSION,createEvidenceCache,getCommitInventory,putCommitInventory,getWorkflowRun,putWorkflowRun,serializeEvidenceCache}=require("../scripts/agent-evidence-cache");
const {RateLimitDeferredError,classifyApiError,createQueryCheckpoint,serializeQueryCheckpoint,withRateAwareRetry,createRateAwareGraphql,createRateAwareRest}=require("../scripts/github-api-budget");
const HEAD="a".repeat(64),OTHER_HEAD="b".repeat(64);
const mergePolicy={
  schemaVersion:1,
  targetBranch:"main",
  maxConcurrentHeldGates:1,
  statuses:["blocked","queued","eligible","held","merged"],
  mergeGateStates:["free","held","released"],
  requiredChecks:["Regression tests","Agent task graph audit","Branch lifecycle audit","Deterministic UI quality"]
};
const fixture=name=>JSON.parse(fs.readFileSync(path.join(__dirname,"fixtures/agent-task-graph",name),"utf8"));
const metadata=(issue,parent,children,writeSet=[],sharedResources=[])=>({schemaVersion:1,issue,parent,children,dependencies:[],writeSet,sharedResources,readiness:"ready",blockers:[],checkpoint:{state:"test",branch:"test-branch",base:"abcdef1234567",nextAction:"run tests"}});
const wrapped=value=>({number:value.issue,body:["<!-- agent-task:v1 -->",String.fromCharCode(96).repeat(3)+"json",JSON.stringify(value),String.fromCharCode(96).repeat(3),"<!-- /agent-task:v1 -->"].join(String.fromCharCode(10))});
const replaceMetadata=(issue,value)=>{
  const startMarker="<!-- agent-task:v1 -->",endMarker="<!-- /agent-task:v1 -->";
  const start=issue.body.indexOf(startMarker),end=issue.body.indexOf(endMarker,start);
  const fence=String.fromCharCode(96).repeat(3);
  const block="\n"+fence+"json\n"+JSON.stringify(value)+"\n"+fence+"\n";
  issue.body=issue.body.slice(0,start+startMarker.length)+block+issue.body.slice(end);
};
test("preserves native closing-issue relationships in the task-graph snapshot",()=>{
  const snapshot=buildTaskGraphSnapshot({
    issues:[{number:1015,title:"task",state:"open",body:""}],
    pullRequests:[{number:1815,state:"open",body:"",closingIssueNumbers:[1015],draft:false,mergeable:true,headRef:"feature/task",headSha:"b".repeat(40),baseRef:"main",baseSha:"a".repeat(40),mergedAt:null,changedPaths:[],changedPathsComplete:true,reviewDecision:"none",unresolvedThreads:0}]
  });
  assert.deepEqual(snapshot.pullRequests[0].closingIssueNumbers,[1015]);
});
test("accepts reciprocal hierarchy with disjoint active write sets",()=>assert.deepEqual(validateTaskGraph(fixture("valid-disjoint.json")),[]));
test("rejects exact and ancestor/descendant write-set collisions",()=>{const e=validateTaskGraph(fixture("overlap.json"));assert.ok(e.some(x=>x.includes("write-set collision")&&x.includes("#101")&&x.includes("#102")));assert.equal(pathsOverlap("src/module/","src/module/file.ts"),true);assert.equal(pathsOverlap("src/a.ts","src/b.ts"),false);});
test("rejects missing reciprocal links",()=>{const e=validateTaskGraph([wrapped(metadata(201,200,[])),wrapped(metadata(200,null,[]))]);assert.ok(e.some(x=>x.includes("does not list this child")));});
test("rejects hierarchy cycles",()=>{const e=validateTaskGraph([wrapped(metadata(301,302,[302])),wrapped(metadata(302,301,[301]))]);assert.ok(e.some(x=>x.includes("hierarchy cycle")));});
test("rejects unsafe paths and incomplete checkpoints",()=>{const m=metadata(401,null,[],["../outside","/absolute"]);m.checkpoint.nextAction="";const e=validateTaskGraph([wrapped(m)]);assert.ok(e.some(x=>x.includes("unsafe writeSet path")));assert.ok(e.some(x=>x.includes("checkpoint requires")));});
test("rejects shared-resource collisions",()=>{const e=validateTaskGraph([wrapped(metadata(501,null,[],["src/a.ts"],["package-lock"])),wrapped(metadata(502,null,[],["src/b.ts"],["package-lock"]))]);assert.ok(e.some(x=>x.includes("shared-resource collision")));});
test("does not reserve queued work against ready work",()=>{const q=metadata(601,null,[],["src/shared.ts"]);q.readiness="queued";assert.deepEqual(validateTaskGraph([wrapped(q),wrapped(metadata(602,null,[],["src/shared.ts"]))]),[]);});
test("rejects issue number mismatch",()=>{const w=wrapped(metadata(701,null,[]));w.number=702;assert.ok(validateTaskGraph([w]).some(x=>x.includes("must match GitHub issue number")));});

test("plan-only checkpoint is reserved for queued tasks without writes",()=>{const queued=metadata(850,null,[]);queued.readiness="queued";queued.checkpoint.branch="plan-only";assert.deepEqual(validateTaskGraph([wrapped(queued)]),[]);const active=metadata(851,null,[]);active.readiness="active";active.checkpoint.branch="plan-only";assert.ok(validateTaskGraph([wrapped(active)]).some(e=>e.includes("plan-only checkpoint is only valid")));});
test("rejects incomplete task metadata markers",()=>{const issue={number:801,body:"<!-- agent-task:v1 -->"};assert.ok(validateTaskGraph([issue]).some(e=>e.includes("markers are missing, incomplete, or duplicated")));});
test("rejects duplicate issue numbers in the captured snapshot",()=>{const item=wrapped(metadata(802,null,[]));assert.ok(validateTaskGraph([item,item]).some(e=>e.includes("duplicate issue number")));});
test("surfaces disjoint ready candidates in the machine-readable queue",()=>{const queue=buildTaskQueue(fixture("valid-disjoint.json"));assert.deepEqual(queue.readyCandidates.map(item=>item.issue),[101,102]);assert.deepEqual(queue.deferredCandidates,[]);});
test("withholds all ready candidates when the graph has a collision",()=>{const queue=buildTaskQueue(fixture("overlap.json"));assert.deepEqual(queue.readyCandidates,[]);assert.ok(queue.deferredCandidates.every(item=>item.reasons.some(reason=>reason.includes("validation failed"))));});
test("defers ready work until its dependency issue is closed",()=>{const dependent=metadata(901,null,[]);dependent.dependencies=[900];const issue=wrapped(dependent);issue.state="open";const dependency={number:900,state:"open",body:""};const queue=buildTaskQueue([dependency,issue]);assert.deepEqual(queue.readyCandidates,[]);assert.ok(queue.deferredCandidates[0].reasons.some(reason=>reason.includes("dependency #900 is open")));});

test("queued tasks do not claim an open PR branch without integration metadata",()=>{const queued=metadata(912,null,[],["src/task.ts"]);queued.readiness="queued";queued.checkpoint.branch="feature/queued";const context=integrationContext([pull(1912,"feature/queued","b".repeat(40))]);assert.deepEqual(validateTaskGraph([wrapped(queued)],context),[]);});
test("closed issues release write-set reservations and leave the ready queue",()=>{const closed=wrapped(metadata(910,null,[],["src/owned.ts"]));closed.state="closed";const ready=wrapped(metadata(911,null,[],["src/owned.ts"]));ready.state="open";assert.deepEqual(validateTaskGraph([closed,ready]),[]);assert.deepEqual(buildTaskQueue([closed,ready]).readyCandidates.map(item=>item.issue),[911]);});

test("merges task-bearing PR API records with ordinary issues and excludes ordinary PRs",()=>{const parent=wrapped(metadata(150,null,[155]));const child=wrapped(metadata(155,150,[]));const ordinaryPr={number:156,state:"open",pull_request:{url:"https://api.github.com/repos/example/repo/pulls/156"},body:"ordinary review"};const issueNodes=[parent,ordinaryPr].filter(issue=>!issue.pull_request).map(({number,title,state,body})=>({number,title,state,body}));const pulls=[{number:155,title:"task PR",state:"open",body:child.body},{number:156,title:"ordinary PR",state:"open",body:"ordinary review"}];const taskPullRequestNodes=pulls.filter(pr=>(pr.body||"").includes("<!-- agent-task:v1 -->")).map(({number,title,state,body})=>({number,title,state,body}));const snapshot=[...issueNodes,...taskPullRequestNodes].sort((a,b)=>a.number-b.number);assert.deepEqual(snapshot.map(issue=>issue.number),[150,155]);assert.deepEqual(validateTaskGraph(snapshot),[]);});

test("closed task-bearing PR nodes remain in hierarchy without reserving completed write sets",()=>{const parent=wrapped(metadata(150,null,[155]));parent.state="open";const completedPr=wrapped(metadata(155,150,[],["src/completed.ts"]));completedPr.state="closed";const ready=wrapped(metadata(156,null,[],["src/completed.ts"]));ready.state="open";assert.deepEqual(validateTaskGraph([parent,completedPr,ready]),[]);assert.deepEqual(buildTaskQueue([parent,completedPr,ready]).readyCandidates.map(item=>item.issue),[156]);});


const integration=(pullRequest,headSha,overrides={})=>({
  pullRequest,
  targetBranch:"main",
  baseSha:"a".repeat(40),
  headSha,
  status:"eligible",
  eligible:true,
  blockers:[],
  nextTransition:"acquire the main merge gate",
  mergeGate:"free",
  checks:mergePolicy.requiredChecks.map((name,index)=>({name,headSha,conclusion:"success",runId:7000+index})),
  reviewState:{decision:"none",unresolvedThreads:0},
  ...overrides
});
const candidate=(issue,pullRequest,branch,headSha,overrides={})=>{
  const value=metadata(issue,null,[],["src/task.ts"]);
  value.checkpoint.branch=branch;
  value.integration=integration(pullRequest,headSha,overrides);
  return wrapped(value);
};
const integrationContext=(pullRequests,targetBranchSha="a".repeat(40))=>({policy:mergePolicy,pullRequests,targetBranchSha});
const pull=(number,branch,headSha,overrides={})=>({
  number,state:"open",draft:false,mergeable:true,headRef:branch,headSha,baseRef:"main",baseSha:"a".repeat(40),changedPaths:["src/task.ts"],changedPathsComplete:true,mergedAt:null,...overrides
});

test("accepts one eligible exact-head candidate with complete checks and resolved reviews",()=>{
  const issue=candidate(1001,1801,"feature/one","b".repeat(40));
  const context=integrationContext([pull(1801,"feature/one","b".repeat(40))]);
  assert.deepEqual(validateTaskGraph([issue],context),[]);
  const queue=buildTaskQueue([issue],context);
  assert.deepEqual(queue.integrationCandidates.map(item=>item.pullRequest),[1801]);
  assert.deepEqual(queue.heldGates,[]);
});

test("enforces a single native closing-issue relationship for each owning PR",()=>{
  const issue=candidate(1010,1810,"feature/one-to-one","b".repeat(40));
  const valid=pull(1810,"feature/one-to-one","b".repeat(40),{closingIssueNumbers:[1010]});
  assert.deepEqual(validateTaskGraph([issue],integrationContext([valid])),[]);
  const missing=pull(1810,"feature/one-to-one","b".repeat(40),{closingIssueNumbers:[]});
  assert.ok(validateTaskGraph([issue],integrationContext([missing])).some(error=>error.includes("must close exactly this issue")));
  const wrong=pull(1810,"feature/one-to-one","b".repeat(40),{closingIssueNumbers:[1011]});
  assert.ok(validateTaskGraph([issue],integrationContext([wrong])).some(error=>error.includes("must close exactly this issue")));
});
test("rejects multiple open PRs claiming the same task issue",()=>{
  const issue=candidate(1011,1811,"feature/primary","b".repeat(40));
  const first=pull(1811,"feature/primary","b".repeat(40),{closingIssueNumbers:[1011]});
  const duplicate=pull(1812,"feature/duplicate","c".repeat(40),{closingIssueNumbers:[1011]});
  const errors=validateTaskGraph([issue],integrationContext([first,duplicate]));
  assert.ok(errors.some(error=>error.includes("multiple open owning PRs")));
  assert.ok(errors.some(error=>error.includes("canonical integration mapping")));
});
test("rejects one PR claiming multiple task issues",()=>{
  const first=candidate(1012,1812,"feature/first","b".repeat(40));
  const second=candidate(1013,1813,"feature/second","c".repeat(40));
  const shared=pull(1812,"feature/first","b".repeat(40),{closingIssueNumbers:[1012,1013]});
  const other=pull(1813,"feature/second","c".repeat(40),{closingIssueNumbers:[1013]});
  const errors=validateTaskGraph([first,second],integrationContext([shared,other]));
  assert.ok(errors.some(error=>error.includes("must close exactly one leaf task issue")));
  assert.ok(errors.some(error=>error.includes("must close exactly this issue")));
});
test("rejects a pull request object used as the canonical task issue",()=>{
  const issue=candidate(1016,1816,"feature/pr-is-not-task","b".repeat(40));
  issue.isPullRequest=true;
  const owner=pull(1816,"feature/pr-is-not-task","b".repeat(40),{closingIssueNumbers:[1016]});
  assert.ok(validateTaskGraph([issue],integrationContext([owner])).some(error=>error.includes("canonical task identity must be a GitHub Issue")));
});
test("closed historical task records do not require retroactive native closing references",()=>{
  const issue=candidate(1017,1817,"feature/legacy-task","b".repeat(40),{status:"merged",eligible:false,mergeGate:"released"});
  issue.state="closed";
  issue.isPullRequest=true;
  const historical=pull(1817,"feature/legacy-task","b".repeat(40),{closingIssueNumbers:[]});
  historical.state="closed";
  historical.merged=true;
  historical.mergedAt="2026-12-22T00:00:00Z";
  assert.deepEqual(validateTaskGraph([issue],integrationContext([historical])),[]);
});
test("rejects task PRs that close another pull request instead of an issue",()=>{
  const issue=candidate(1014,1814,"feature/no-pr-target","b".repeat(40));
  const owner=pull(1814,"feature/no-pr-target","b".repeat(40),{closingIssueNumbers:[1815]});
  const target=pull(1815,"feature/target","c".repeat(40),{closingIssueNumbers:[]});
  const errors=validateTaskGraph([issue],integrationContext([owner,target]));
  assert.ok(errors.some(error=>error.includes("references PR #1815")));
});
test("rejects more than one held main merge gate",()=>{
  const first=candidate(1002,1802,"feature/first","b".repeat(40),{status:"held",mergeGate:"held"});
  const second=candidate(1003,1803,"feature/second","c".repeat(40),{status:"held",mergeGate:"held"});
  const context=integrationContext([pull(1802,"feature/first","b".repeat(40)),pull(1803,"feature/second","c".repeat(40))]);
  assert.ok(validateTaskGraph([first,second],context).some(error=>error.includes("maximum is 1")));
});

test("rejects an eligible candidate with stale base or head SHAs",()=>{
  const staleBase=candidate(1004,1804,"feature/stale-base","b".repeat(40));
  const baseErrors=validateTaskGraph([staleBase],integrationContext([pull(1804,"feature/stale-base","b".repeat(40))],"d".repeat(40)));
  assert.ok(baseErrors.some(error=>error.includes("target branch SHA changed")));
  const staleHead=candidate(1005,1805,"feature/stale-head","b".repeat(40));
  const headErrors=validateTaskGraph([staleHead],integrationContext([pull(1805,"feature/stale-head","c".repeat(40))]));
  assert.ok(headErrors.some(error=>error.includes("pull request head SHA changed")));
});

test("rejects an eligible candidate when the actual PR base SHA differs from the recorded base",()=>{
  const head="b".repeat(40);
  const issue=candidate(1013,1813,"feature/base-drift",head);
  const changedBase=pull(1813,"feature/base-drift",head,{baseSha:"c".repeat(40)});
  assert.ok(validateTaskGraph([issue],integrationContext([changedBase])).some(error=>error.includes("pull request base SHA changed")));
});

test("rejects PR diffs outside the reserved write set or incomplete file inventories",()=>{
  const head="b".repeat(40);
  const outside=candidate(1014,1814,"feature/unreserved",head);
  const outsidePr=pull(1814,"feature/unreserved",head,{changedPaths:["src/other.ts"]});
  assert.ok(validateTaskGraph([outside],integrationContext([outsidePr])).some(error=>error.includes("outside its reserved write set")));
  const incomplete=candidate(1015,1815,"feature/incomplete",head);
  const incompletePr=pull(1815,"feature/incomplete",head,{changedPathsComplete:false});
  assert.ok(validateTaskGraph([incomplete],integrationContext([incompletePr])).some(error=>error.includes("complete pull-request changed-file list")));
});

test("rejects PR branches that do not match their task checkpoint",()=>{
  const head="b".repeat(40);
  const issue=candidate(1016,1816,"feature/expected",head);
  const mismatched=pull(1816,"feature/actual",head);
  assert.ok(validateTaskGraph([issue],integrationContext([mismatched])).some(error=>error.includes("branch does not match")));
});

test("accepts full SHA-256 repository object identifiers for base, head, and checks",()=>{
  const head="b".repeat(64);
  const issue=candidate(1017,1817,"feature/sha256",head);
  const pr=pull(1817,"feature/sha256",head,{baseSha:"a".repeat(64)});
  const value=metadataFromIssue(issue);
  value.integration.baseSha="a".repeat(64);
  replaceMetadata(issue,value);
  const context=integrationContext([pr],"a".repeat(64));
  assert.deepEqual(validateTaskGraph([issue],context),[]);
});

test("accepts optional exact workflow name and run attempt fields in integration check evidence",()=>{
  const head="b".repeat(64);
  const issue=candidate(1020,1820,"feature/workflow-attempt",head);
  const value=metadataFromIssue(issue);
  value.integration.checks[0].workflowName="Agent task graph audit after PR checks";
  value.integration.checks[0].runAttempt=2;
  replaceMetadata(issue,value);
  const context=integrationContext([pull(1820,"feature/workflow-attempt",head)]);
  assert.deepEqual(validateTaskGraph([issue],context),[]);
  const invalid=metadataFromIssue(issue);
  invalid.integration.checks[0].runAttempt=0;
  replaceMetadata(issue,invalid);
  assert.ok(validateTaskGraph([issue],context).some(error=>error.includes("malformed check evidence")));
  const invalidName=metadataFromIssue(issue);
  invalidName.integration.checks[0].runAttempt=2;
  invalidName.integration.checks[0].workflowName="  ";
  replaceMetadata(issue,invalidName);
  assert.ok(validateTaskGraph([issue],context).some(error=>error.includes("malformed check evidence")));
});

test("requires UI quality evidence only when the exact PR diff matches UI-quality paths",()=>{
  const head="b".repeat(40);
  const nonUi=candidate(1021,1821,"feature/non-ui-checks",head,{checks:integration(1821,head).checks.filter(check=>check.name!=="Deterministic UI quality")});
  const nonUiPr=pull(1821,"feature/non-ui-checks",head,{changedPaths:["src/task.ts"]});
  assert.deepEqual(validateTaskGraph([nonUi],integrationContext([nonUiPr])),[]);

  const ui=candidate(1022,1822,"feature/ui-checks",head,{checks:integration(1822,head).checks.filter(check=>check.name!=="Deterministic UI quality")});
  const uiMetadata=metadataFromIssue(ui);
  uiMetadata.writeSet=["src/app.ts"];
  replaceMetadata(ui,uiMetadata);
  const uiPr=pull(1822,"feature/ui-checks",head,{changedPaths:["src/app.ts"]});
  assert.ok(validateTaskGraph([ui],integrationContext([uiPr])).some(error=>error.includes("Deterministic UI quality")));

  const uiComplete=metadataFromIssue(ui);
  uiComplete.integration.checks.push({name:"Deterministic UI quality",headSha:head,conclusion:"success",runId:7999});
  replaceMetadata(ui,uiComplete);
  assert.deepEqual(validateTaskGraph([ui],integrationContext([uiPr])),[]);
});

test("rejects eligible candidates with incomplete exact-head checks or unresolved review threads",()=>{
  const head="b".repeat(40);
  const missingCheck=candidate(1006,1806,"feature/checks",head,{checks:[]});
  assert.ok(validateTaskGraph([missingCheck],integrationContext([pull(1806,"feature/checks",head)])).some(error=>error.includes("successful exact-head check evidence")));
  const unresolved=candidate(1007,1807,"feature/review",head,{reviewState:{decision:"none",unresolvedThreads:1}});
  assert.ok(validateTaskGraph([unresolved],integrationContext([pull(1807,"feature/review",head)])).some(error=>error.includes("resolved review threads")));
});

test("rejects a draft or unmergeable PR marked eligible",()=>{
  const head="b".repeat(40);
  const draft=candidate(1008,1808,"feature/draft",head);
  assert.ok(validateTaskGraph([draft],integrationContext([pull(1808,"feature/draft",head,{draft:true})])).some(error=>error.includes("non-draft, mergeable PR")));
  const unmergeable=candidate(1009,1809,"feature/conflict",head);
  assert.ok(validateTaskGraph([unmergeable],integrationContext([pull(1809,"feature/conflict",head,{mergeable:false})])).some(error=>error.includes("non-draft, mergeable PR")));
});

test("closed task records do not claim live PR branch ownership",()=>{
  const historical=wrapped(metadata(1018,null,[]));
  historical.state="closed";
  const historicalMetadata=metadataFromIssue(historical);
  historicalMetadata.checkpoint.branch="feature/current";
  replaceMetadata(historical,historicalMetadata);
  const active=candidate(1019,1819,"feature/current","b".repeat(40));
  const context=integrationContext([pull(1819,"feature/current","b".repeat(40))]);
  assert.deepEqual(validateTaskGraph([historical,active],context),[]);
});

test("requires an integration record for every open PR matching a tracked task branch",()=>{
  const value=metadata(1010,null,[]);
  value.checkpoint.branch="feature/missing-integration";
  const issue=wrapped(value);
  const context=integrationContext([pull(1810,"feature/missing-integration","b".repeat(40))]);
  assert.ok(validateTaskGraph([issue],context).some(error=>error.includes("has no integration queue record")));
});

test("keeps stale queued candidates deferred instead of claiming eligibility",()=>{
  const head="b".repeat(40);
  const issue=candidate(1011,1811,"feature/queued",head,{
    status:"queued",eligible:false,blockers:["exact-head checks pending"],mergeGate:"free"
  });
  const context=integrationContext([pull(1811,"feature/queued","c".repeat(40))],"d".repeat(40));
  assert.deepEqual(validateTaskGraph([issue],context),[]);
  const queue=buildTaskQueue([issue],context);
  assert.ok(queue.integrationCandidates[0].staleReasons.length>=2);
  assert.ok(queue.deferredCandidates[0].reasons.some(reason=>reason.includes("integration status is queued")));
});

test("models gate acquire and release as explicit state transitions",()=>{
  const head="b".repeat(40);
  const issue=candidate(1012,1812,"feature/gate",head);
  const pr=pull(1812,"feature/gate",head);
  const context=integrationContext([pr]);
  assert.deepEqual(validateTaskGraph([issue],context),[]);
  const held=JSON.parse(JSON.stringify(issue));
  const meta=metadataFromIssue(held);
  meta.integration.status="held";
  meta.integration.mergeGate="held";
  replaceMetadata(held,meta);
  assert.deepEqual(validateTaskGraph([held],context),[]);
  const merged=JSON.parse(JSON.stringify(held));
  const mergedMeta=metadataFromIssue(merged);
  mergedMeta.integration.status="merged";
  mergedMeta.integration.eligible=false;
  mergedMeta.integration.mergeGate="released";
  replaceMetadata(merged,mergedMeta);
  const mergedContext=integrationContext([{...pr,state:"closed",mergedAt:"2026-12-13T00:00:00Z"}]);
  assert.deepEqual(validateTaskGraph([merged],mergedContext),[]);
});

// M-11 event audit and snapshot tests stay in the repository's already-registered test suite.
(() => {
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateAgentEventSnapshot,
  parseCommitTrailers
} = require("../scripts/agent-event-audit");
const { validateEventMetadata } = require("../scripts/agent-event-metadata");

const EFFECTIVE_AT = "2026-12-14T14:24:32Z";
const ACTIVATION_HEAD = "a".repeat(64);
const PR_HEAD = "b".repeat(64);
const MERGE_SHA = "c".repeat(64);

function eventBlock(overrides = {}) {
  const metadata = {
    taskId: "task-381",
    executionId: "exec-381",
    eventId: "evt-381",
    occurredAt: "2026-12-14T14:30:00Z",
    runId: null,
    ...overrides
  };
  return "<!-- agent-event:v1 -->\n```json\n" + JSON.stringify({ schemaVersion: 2, ...metadata }, null, 2) + "\n```\n<!-- /agent-event:v1 -->";
}

function taskBlock(runId = 123, headSha = PR_HEAD) {
  const value = {
    schemaVersion: 1,
    issue: 381,
    parent: 376,
    children: [],
    dependencies: [],
    writeSet: ["src/example.js"],
    readiness: "active",
    blockers: [],
    integration: {
      pullRequest: 381,
      checks: [{ name: "Regression tests", headSha, conclusion: "success", runId }]
    }
  };
  return "<!-- agent-task:v1 -->\n```json\n" + JSON.stringify(value, null, 2) + "\n```\n<!-- /agent-task:v1 -->";
}

function baseSnapshot(overrides = {}) {
  const createdAt = "2026-12-14T14:30:00Z";
  const metadata = {
    taskId: "task-381",
    executionId: "exec-381",
    eventId: "evt-381",
    occurredAt: createdAt,
    runId: null,
    recordedAt: "2026-12-14T14:30:01Z"
  };
  const issue = {
    number: 381,
    title: "Durable event metadata",
    state: "open",
    createdAt,
    updatedAt: "2026-12-14T14:30:01Z",
    authorLogin: "owner",
    body: "<!-- authored-by:assistant -->\n" + eventBlock(metadata) + "\n" + taskBlock()
  };
  const activation = {
    number: 380,
    title: "Canonical M-11 snapshot",
    state: "closed",
    createdAt: "2026-12-14T14:00:54Z",
    updatedAt: EFFECTIVE_AT,
    authorLogin: "owner",
    body: "<!-- authored-by:assistant -->",
    headSha: ACTIVATION_HEAD,
    mergedAt: EFFECTIVE_AT,
    mergeCommitSha: "d".repeat(64),
    mergeCommit: { sha: "d".repeat(64), committedAt: "2026-12-14T14:24:31Z", message: "activation snapshot merge" },
    commits: [{
      sha: ACTIVATION_HEAD,
      message: "snapshot commit",
      committedAt: "2026-12-14T14:20:00Z",
      authoredAt: "2026-12-14T14:20:00Z",
      parentShas: []
    }]
  };
  const pr = {
    number: 381,
    title: "Durable event metadata",
    state: "open",
    createdAt,
    updatedAt: createdAt,
    authorLogin: "owner",
    body: "<!-- authored-by:assistant -->\n" + eventBlock({ ...metadata, eventId: "evt-pr-381" }),
    headSha: PR_HEAD,
    mergedAt: null,
    mergeCommitSha: null,
    mergeCommit: null,
    commits: [{
      sha: PR_HEAD,
      message: "implementation commit without trailers; correlated by PR",
      committedAt: "2026-12-14T14:31:00Z",
      authoredAt: "2026-12-14T14:30:30Z",
      authorLogin: "owner",
      committerLogin: "owner",
      parentShas: [ACTIVATION_HEAD]
    }]
  };
  const run = {
    id: 123,
    name: "Regression tests",
    event: "pull_request",
    headSha: PR_HEAD,
    status: "completed",
    conclusion: "success",
    createdAt: "2026-12-14T14:31:30Z",
    updatedAt: "2026-12-14T14:32:00Z",
    runAttempt: 1,
    workflowId: 1,
    actorLogin: "owner",
    triggeringActorLogin: "owner",
    pullRequests: [381]
  };
  return {
    repositoryFullName: "owner/repo",
    defaultBranch: "main",
    targetBranchSha: PR_HEAD,
    issues: [issue],
    pullRequests: [activation, pr],
    comments: [],
    workflowRuns: [run],
    ...overrides
  };
}

test("accepts source-native issue/PR events, intermediate commits, and correlated workflow runs", () => {
  const result = validateAgentEventSnapshot(baseSnapshot());
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.effectiveAt, EFFECTIVE_AT);
  assert.equal(result.issuesChecked, 1);
  assert.equal(result.pullRequestsChecked, 1);
  assert.equal(result.commitsChecked, 1);
  assert.equal(result.workflowChecksChecked, 1);
  assert.equal(result.workflowRunsChecked, 1);
});

test("allows commits recorded after their producing workflow completes and validates PR linkage", () => {
  const snapshot = baseSnapshot();
  const commit = snapshot.pullRequests[1].commits[0];
  commit.message = [
    "trusted-controller commit application",
    "",
    "Task-Id: task-381",
    "Execution-Id: exec-commit-381",
    "Event-Id: evt-commit-381",
    "Run-Id: 123"
  ].join("\n");
  commit.committedAt = "2026-12-14T14:35:00Z";
  snapshot.workflowRuns[0].createdAt = "2026-12-14T14:31:30Z";
  snapshot.workflowRuns[0].updatedAt = "2026-12-14T14:32:00Z";

  const valid = validateAgentEventSnapshot(snapshot);
  assert.equal(valid.ok, true, valid.errors.join("\n"));

  snapshot.workflowRuns[0].pullRequests = [999];
  const invalid = validateAgentEventSnapshot(snapshot);
  assert.ok(invalid.errors.some(error =>
    error.includes("runId does not link back to pull request #381")
  ));
});

test("issue-body edits preserve the source-native creation event timestamp", () => {
  const snapshot = baseSnapshot();
  const createdAt = snapshot.issues[0].createdAt;
  const editedAt = "2026-12-14T14:40:00Z";
  snapshot.issues[0].updatedAt = editedAt;
  snapshot.issues[0].body = "<!-- authored-by:assistant -->\n" +
    eventBlock({ occurredAt: editedAt }) + "\n" + taskBlock();
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error =>
    error.includes("issue #381 occurredAt does not match its source-native createdAt timestamp")
  ));
  assert.notEqual(createdAt, editedAt);
});

test("event runId accepts null or decimal strings but rejects JSON numbers", () => {
  const metadata = {
    schemaVersion: 2,
    taskId: "task-381",
    executionId: "exec-381",
    eventId: "evt-run-id-type",
    occurredAt: "2026-12-14T14:30:00Z",
    runId: null
  };
  assert.equal(validateEventMetadata(metadata), metadata);
  assert.equal(validateEventMetadata({ ...metadata, runId: "123" }).runId, "123");
  assert.throws(
    () => validateEventMetadata({ ...metadata, runId: 123 }),
    /runId has an invalid format/
  );
});

test("a merge commit is a PR event mirror only when every metadata field matches", () => {
  const metadata = {
    taskId: "task-381",
    executionId: "exec-381",
    eventId: "evt-pr-381",
    occurredAt: "2026-12-14T14:30:00Z",
    runId: null,
    recordedAt: "2026-12-14T14:30:01Z"
  };
  const message = [
    "merge: preserve exact PR event provenance",
    "",
    "Task-Id: " + metadata.taskId,
    "Execution-Id: " + metadata.executionId,
    "Event-Id: " + metadata.eventId,
    "Occurred-At: " + metadata.occurredAt,
    "Recorded-At: " + metadata.recordedAt
  ].join("\n");
  const commit = {
    sha: MERGE_SHA,
    committedAt: "2026-12-14T14:35:00Z",
    message
  };
  const seen = new Map([[metadata.eventId, { source: "PR #381", metadata }]]);
  const errors = [];
  const parsed = require("../scripts/agent-event-audit").validateCommitMetadata(
    commit, "PR #381 merge commit", seen, errors, true, "PR #381"
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(parsed, metadata);

  const mismatched = {
    ...commit,
    message: message.replace("Execution-Id: exec-381", "Execution-Id: exec-other")
  };
  const mismatchErrors = [];
  require("../scripts/agent-event-audit").validateCommitMetadata(
    mismatched,
    "PR #381 merge commit",
    new Map([[metadata.eventId, { source: "PR #381", metadata }]]),
    mismatchErrors,
    true,
    "PR #381"
  );
  assert.ok(mismatchErrors.some(error => error.includes("duplicates eventId evt-pr-381")));
});

test("allows exact repeated event trailers across commits from one PR execution", () => {
  const snapshot = baseSnapshot();
  const metadata = {
    taskId: "issue-381",
    executionId: "exec-381-multi-commit",
    eventId: "evt-381-multi-commit",
    occurredAt: "2026-12-14T14:30:45Z",
    runId: null
  };
  const message = [
    "feat: one bounded execution step",
    "",
    "Task-Id: " + metadata.taskId,
    "Execution-Id: " + metadata.executionId,
    "Event-Id: " + metadata.eventId,
    "Occurred-At: " + metadata.occurredAt
  ].join("\n");
  snapshot.pullRequests[1].commits = [
    { ...snapshot.pullRequests[1].commits[0], sha: "1".repeat(64), message, committedAt: "2026-12-14T14:31:00Z" },
    { ...snapshot.pullRequests[1].commits[0], sha: "2".repeat(64), message, committedAt: "2026-12-14T14:31:10Z" },
    { ...snapshot.pullRequests[1].commits[0], sha: PR_HEAD, message, committedAt: "2026-12-14T14:31:20Z" }
  ];
  const result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.commitsChecked, 3);
});

test("rejects repeated commit event IDs across PRs or with different execution metadata", () => {
  const makeCommit = (sha, executionId) => ({
    sha,
    committedAt: "2026-12-14T14:31:00Z",
    message: [
      "feat: bounded execution step",
      "",
      "Task-Id: issue-381",
      "Execution-Id: " + executionId,
      "Event-Id: evt-381-cross-scope",
      "Occurred-At: 2026-12-14T14:30:45Z"
    ].join("\n")
  });
  const seen = new Map();
  const { validateCommitMetadata } = require("../scripts/agent-event-audit");
  const errors = [];
  validateCommitMetadata(makeCommit("4".repeat(64), "exec-381"), "PR #381 commit A", seen, errors, false, null, "PR #381");
  validateCommitMetadata(makeCommit("5".repeat(64), "exec-381"), "PR #381 commit B", seen, errors, false, null, "PR #381");
  assert.equal(errors.length, 0);

  validateCommitMetadata(makeCommit("6".repeat(64), "exec-other"), "PR #381 commit C", seen, errors, false, null, "PR #381");
  assert.ok(errors.some(error => error.includes("duplicates eventId evt-381-cross-scope")));

  const crossPrErrors = [];
  const crossPrSeen = new Map();
  validateCommitMetadata(makeCommit("7".repeat(64), "exec-381"), "PR #381 commit A", crossPrSeen, crossPrErrors, false, null, "PR #381");
  validateCommitMetadata(makeCommit("8".repeat(64), "exec-381"), "PR #382 commit A", crossPrSeen, crossPrErrors, false, null, "PR #382");
  assert.ok(crossPrErrors.some(error => error.includes("duplicates eventId evt-381-cross-scope")));
});

test("grandfathers workflow evidence created before M-11 activation", () => {
  const snapshot = baseSnapshot();
  snapshot.workflowRuns[0] = { id: 123, legacy: true, preActivation: true };
  const result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));
});

test("does not retroactively require event metadata for pre-activation records", () => {
  const snapshot = baseSnapshot();
  snapshot.issues.push({
    number: 379,
    title: "Historical plan",
    state: "open",
    createdAt: "2026-12-14T13:25:00Z",
    updatedAt: "2026-12-14T13:25:00Z",
    authorLogin: "owner",
    body: "<!-- authored-by:assistant --> historical issue without an event block"
  });
  const result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));
});

test("requires machine-readable event metadata for assistant-authored records created after activation", () => {
  const snapshot = baseSnapshot();
  snapshot.issues[0].body = "<!-- authored-by:assistant -->\n" + taskBlock();
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("issue #381") && error.includes("no agent-event:v1 block")));
});

test("validates assistant-authored issue comments, PR comments, submitted reviews, and inline PR review comments", () => {
  const snapshot = baseSnapshot();
  const body = eventId => "<!-- authored-by:assistant -->\n" + eventBlock({ eventId });
  snapshot.comments = [
    { id: 901, kind: "issue_comment", parentNumber: 381, body: body("evt-issue-comment"), createdAt: "2026-12-14T14:30:00Z", authorLogin: "owner" },
    { id: 902, kind: "pull_request_comment", parentNumber: 381, body: body("evt-pr-comment"), createdAt: "2026-12-14T14:30:00Z", authorLogin: "owner" },
    { id: 903, kind: "pull_request_review", parentNumber: 381, body: body("evt-pr-review"), createdAt: "2026-12-14T14:30:00Z", submittedAt: "2026-12-14T14:30:00Z", authorLogin: "owner" },
    { id: 904, kind: "pull_request_review_comment", parentNumber: 381, body: body("evt-inline-review"), createdAt: "2026-12-14T14:30:00Z", authorLogin: "owner" }
  ];
  const result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.commentsChecked, 3);
  assert.equal(result.reviewsChecked, 1);
});

test("requires event metadata on assistant-authored comments created after activation", () => {
  const snapshot = baseSnapshot();
  snapshot.comments = [{
    id: 905, kind: "issue_comment", parentNumber: 381,
    body: "<!-- authored-by:assistant --> missing event block",
    createdAt: "2026-12-14T14:30:00Z", authorLogin: "owner"
  }];
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("issue comment #905") && error.includes("no agent-event:v1 block")));
});

test("grandfathers pre-activation comment metadata without retroactively enforcing the new schema", () => {
  const snapshot = baseSnapshot();
  const fence = String.fromCharCode(96).repeat(3);
  snapshot.comments = [{
    id: 908, kind: "issue_comment", parentNumber: 381,
    body: "<!-- authored-by:assistant -->\n<!-- agent-event:v1 -->\n" + fence + "json\n" +
      JSON.stringify({ schemaVersion: 1, agentId: "legacy-agent" }) +
      "\n" + fence + "\n<!-- /agent-event:v1 -->",
    createdAt: "2026-12-14T14:20:00Z", authorLogin: "owner"
  }];
  const result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.commentsChecked, 0);
});

test("rejects duplicate event IDs across issue, comment, and review records", () => {
  const snapshot = baseSnapshot();
  snapshot.comments = [{
    id: 906, kind: "pull_request_review", parentNumber: 381,
    body: "<!-- authored-by:assistant -->\n" + eventBlock({ eventId: "evt-381" }),
    createdAt: "2026-12-14T14:30:00Z", submittedAt: "2026-12-14T14:30:00Z", authorLogin: "owner"
  }];
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("duplicates eventId evt-381")));
});

test("matches review occurredAt to submittedAt and comment occurredAt to createdAt", () => {
  const snapshot = baseSnapshot();
  snapshot.comments = [{
    id: 907, kind: "pull_request_review", parentNumber: 381,
    body: "<!-- authored-by:assistant -->\n" + eventBlock({ eventId: "evt-review-time", occurredAt: "2026-12-14T14:30:00Z" }),
    createdAt: "2026-12-14T14:31:00Z", submittedAt: "2026-12-14T14:30:00Z", authorLogin: "owner"
  }];
  const valid = validateAgentEventSnapshot(snapshot);
  assert.equal(valid.errors.some(error => error.includes("submittedAt timestamp")), false);

  snapshot.comments[0].body = "<!-- authored-by:assistant -->\n" +
    eventBlock({ eventId: "evt-review-time", occurredAt: "2026-12-14T14:31:00Z" });
  const invalid = validateAgentEventSnapshot(snapshot);
  assert.ok(invalid.errors.some(error => error.includes("occurredAt does not match its source-native submittedAt timestamp")));
});

test("rejects duplicate event IDs across source records", () => {
  const snapshot = baseSnapshot();
  snapshot.issues.push({
    number: 382,
    title: "Duplicate event",
    state: "open",
    createdAt: "2026-12-14T14:33:00Z",
    updatedAt: "2026-12-14T14:33:00Z",
    authorLogin: "owner",
    body: "<!-- authored-by:assistant -->\n" + eventBlock({
      taskId: "task-382",
      executionId: "exec-382",
      eventId: "evt-381",
      occurredAt: "2026-12-14T14:33:00Z"
    })
  });
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("duplicates eventId evt-381")));
});

test("rejects forbidden agent identity and non-chronological recording timestamps", () => {
  const snapshot = baseSnapshot();
  const bad = {
    schemaVersion: 1,
    taskId: "task-381",
    executionId: "exec-381",
    eventId: "evt-381",
    agentId: "agent-legacy",
    occurredAt: "2026-12-14T14:30:00Z",
    runId: null
  };
  snapshot.issues[0].body = "<!-- authored-by:assistant -->\n<!-- agent-event:v1 -->\n```json\n" +
    JSON.stringify(bad) + "\n```\n<!-- /agent-event:v1 -->\n" + taskBlock();
  let result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("agentId is not part of the event contract")));

  snapshot.issues[0].body = "<!-- authored-by:assistant -->\n" + eventBlock({
    occurredAt: "2026-12-14T14:30:00Z",
    recordedAt: "2026-12-14T14:29:59Z"
  }) + "\n" + taskBlock();
  result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("recordedAt precedes occurredAt")));
});

test("requires merge trailers only from the repository audit activation, preserving immutable earlier merges", () => {
  const snapshot = baseSnapshot();
  snapshot.pullRequests[1].state = "closed";
  snapshot.pullRequests[1].mergedAt = "2026-12-14T14:40:03Z";
  snapshot.pullRequests[1].mergeCommitSha = MERGE_SHA;
  snapshot.pullRequests[1].mergeCommit = {
    sha: MERGE_SHA,
    committedAt: "2026-12-14T14:40:02Z",
    message: "historical merge without commit trailers"
  };
  let result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));

  const activationHead = "f".repeat(64);
  const activationMerge = "a".repeat(64);
  const trailerActivation = {
    number: 437,
    title: "M-11 audit activation",
    state: "closed",
    createdAt: "2026-12-14T14:41:00Z",
    updatedAt: "2026-12-14T14:42:03Z",
    authorLogin: "owner",
    body: "<!-- authored-by:assistant -->\n" + eventBlock({
      taskId: "issue-379",
      executionId: "exec-audit-activation",
      eventId: "evt-audit-activation",
      occurredAt: "2026-12-14T14:41:00Z"
    }),
    headSha: activationHead,
    mergedAt: "2026-12-14T14:42:03Z",
    mergeCommitSha: activationMerge,
    mergeCommit: {
      sha: activationMerge,
      committedAt: "2026-12-14T14:42:02Z",
      message: [
        "feat: activate M-11 merge trailer enforcement",
        "",
        "Task-Id: issue-379",
        "Execution-Id: exec-audit-activation-merge",
        "Event-Id: evt-audit-activation-merge",
        "Occurred-At: 2026-12-14T14:42:01Z"
      ].join("\n")
    },
    commits: [{
      sha: activationHead,
      message: "audit implementation commit",
      committedAt: "2026-12-14T14:41:30Z",
      authoredAt: "2026-12-14T14:41:25Z",
      authorLogin: "owner",
      committerLogin: "owner",
      parentShas: [ACTIVATION_HEAD]
    }]
  };
  snapshot.pullRequests.push(trailerActivation);
  result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));

  trailerActivation.mergeCommit.message = "feat: merge without required metadata";
  result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("missing required task/execution/event commit trailers")));
});

test("correlates a recorded run attempt instead of confusing later reruns", () => {
  const snapshot = baseSnapshot();
  snapshot.issues[0].body = snapshot.issues[0].body.replace('"runId": 123', '"runId": 123,\n          "runAttempt": 2');
  snapshot.workflowRuns[0].runAttempt = 3;
  snapshot.workflowRuns[0].conclusion = "failure";
  snapshot.workflowRuns[0].attempts = [{
    runAttempt: 2,
    name: "Regression tests",
    headSha: PR_HEAD,
    status: "completed",
    conclusion: "success",
    createdAt: "2026-12-14T14:31:30Z",
    updatedAt: "2026-12-14T14:32:00Z",
    pullRequests: [381]
  }];
  let result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));

  snapshot.workflowRuns[0].attempts[0].conclusion = "failure";
  result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("has a different conclusion")));
});

test("distinguishes logical check labels from explicit workflow names", () => {
  const snapshot = baseSnapshot();
  snapshot.issues[0].body = snapshot.issues[0].body.replace('"name": "Regression tests"', '"name": "Post-merge regression tests"');
  let result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));

  snapshot.issues[0].body = snapshot.issues[0].body.replace('"name": "Post-merge regression tests",', '"name": "Post-merge regression tests",\n          "workflowName": "Wrong workflow",');
  result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("has a different workflow name")));
});

test("rejects workflow evidence whose external run does not match the recorded head", () => {
  const snapshot = baseSnapshot();
  snapshot.workflowRuns[0].headSha = "e".repeat(64);
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("has a different head SHA")));
});

test("rejects a post-activation commit whose event time is later than its native commit time", () => {
  const snapshot = baseSnapshot();
  snapshot.pullRequests[1].commits[0].message = [
    "feat: malformed commit event",
    "",
    "Task-Id: task-381",
    "Execution-Id: exec-commit-381",
    "Event-Id: evt-commit-381",
    "Occurred-At: 2026-12-14T14:32:00Z"
  ].join("\n");
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("Occurred-At is later than the source-native commit timestamp")));
});

test("parses unique commit trailers without treating GitHub author accounts as worker identities", () => {
  const parsed = parseCommitTrailers([
    "Task-Id: issue-376",
    "Execution-Id: exec-376",
    "Event-Id: evt-376",
    "Occurred-At: 2026-12-14T14:53:16Z"
  ].join("\n"));
  assert.equal(parsed.hasAny, true);
  assert.deepEqual(parsed.duplicates, []);
  assert.equal(parsed.values["Task-Id"], "issue-376");
});

test("resolves non-null event runId to its source workflow run and time window", () => {
  const snapshot = baseSnapshot();
  snapshot.pullRequests[1].createdAt = "2026-12-14T14:29:50Z";
  snapshot.pullRequests[1].updatedAt = "2026-12-14T14:29:51Z";
  snapshot.pullRequests[1].body = "<!-- authored-by:assistant -->\n" + eventBlock({
    eventId: "evt-pr-381",
    occurredAt: "2026-12-14T14:29:50Z",
    recordedAt: "2026-12-14T14:29:51Z"
  });
  snapshot.issues[0].createdAt = "2026-12-14T14:30:05Z";
  snapshot.issues[0].updatedAt = "2026-12-14T14:30:06Z";
  snapshot.issues[0].body = "<!-- authored-by:assistant -->\n" + eventBlock({
    occurredAt: "2026-12-14T14:30:05Z",
    recordedAt: "2026-12-14T14:30:06Z",
    runId: "123"
  }) + "\n" + taskBlock();
  snapshot.workflowRuns[0].createdAt = "2026-12-14T14:30:06Z";
  snapshot.workflowRuns[0].updatedAt = "2026-12-14T14:32:00Z";
  const result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.eventRunIdsChecked, 1);

  snapshot.workflowRuns[0].createdAt = "2026-12-14T14:30:04Z";
  const invalid = validateAgentEventSnapshot(snapshot);
  assert.ok(invalid.errors.some(error => error.includes("event time is later than workflow run #123 start time")));
});


test("ignores task-marker text inside fenced workspace dispatch payloads", () => {
  const issue = wrapped(metadata(803, null, []));
  const payload = JSON.stringify({ files: [{ content: "<!-- agent-task:v1 -->" + String.fromCharCode(10) + "<!-- /agent-task:v1 -->" }] });
  issue.body = "<!-- agent-workspace:dispatch:v1 -->" + String.fromCharCode(10) + "```json" + String.fromCharCode(10) + payload + String.fromCharCode(10) + "```" + String.fromCharCode(10) + issue.body;
  assert.equal(metadataFromIssue(issue).issue, 803);
});

test("dispatch-only workspace payload is not task metadata", () => {
  const payload = JSON.stringify({ files: [{ content: "<!-- agent-task:v1 -->\n<!-- /agent-task:v1 -->" }] });
  const issue = {
    number: 805,
    body: "<!-- agent-workspace:dispatch:v1 -->" + String.fromCharCode(10) +
      "```json" + String.fromCharCode(10) + payload + String.fromCharCode(10) + "```"
  };
  assert.equal(metadataFromIssue(issue), null);
});

test("rejects duplicate top-level task metadata blocks", () => {
  const issue = wrapped(metadata(804, null, []));
  issue.body += String.fromCharCode(10) + "<!-- agent-task:v1 -->" +
    String.fromCharCode(10) + "```json" + String.fromCharCode(10) + "{}" +
    String.fromCharCode(10) + "```" + String.fromCharCode(10) + "<!-- /agent-task:v1 -->";
  assert.throws(() => metadataFromIssue(issue), error => error.message.includes("markers are missing, incomplete, or duplicated"));
});

test("ignores event-marker text embedded in fenced workspace dispatch payloads", () => {
  const snapshot = baseSnapshot();
  const payload = JSON.stringify({ files: [{ content: "<!-- agent-event:v1 -->" + String.fromCharCode(10) + "<!-- /agent-event:v1 -->" }] });
  snapshot.issues[0].body = "<!-- agent-workspace:dispatch:v1 -->" + String.fromCharCode(10) + "```json" + String.fromCharCode(10) + payload + String.fromCharCode(10) + "```" + String.fromCharCode(10) + snapshot.issues[0].body;
  const result = validateAgentEventSnapshot(snapshot);
  assert.equal(result.ok, true, result.errors.join(String.fromCharCode(10)));
});

test("rejects duplicate top-level event metadata blocks", () => {
  const snapshot = baseSnapshot();
  snapshot.issues[0].body += String.fromCharCode(10) + eventBlock({
    taskId: "task-duplicate", executionId: "exec-duplicate", eventId: "evt-duplicate"
  });
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("invalid event metadata") && error.includes("duplicated")));
});
})();

(() => {
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  REPOSITORY_QUERY,
  captureRepositorySnapshot,
  parseTaskMetadata,
  trackedPullRequestNumbers,
  listPullRequestCommits,
  captureWorkflowRuns,
  buildEventCommitsQuery,
  buildCommentReviewPageQuery,
  captureCommentReviewRecords
} = require("../scripts/github-task-snapshot");

const HEAD = "b".repeat(64);
const MERGE = "c".repeat(64);
const RUN_ID = 77;

function taskBody(runAttempt) {
  const check = { name: "Regression tests", headSha: HEAD, conclusion: "success", runId: RUN_ID };
  if (runAttempt !== undefined) check.runAttempt = runAttempt;
  const task = { integration: { pullRequest: 2, checks: [check] } };
  return "<!-- agent-task:v1 -->\n```json\n" + JSON.stringify(task) + "\n```\n<!-- /agent-task:v1 -->";
}

function commitRecord(sha, committedAt) {
  return {
    sha,
    commit: {
      message: "feat: correlated work",
      author: { date: committedAt, name: "Author", email: "author@example.test" },
      committer: { date: committedAt, name: "Committer", email: "committer@example.test" }
    },
    author: { login: "owner" },
    committer: { login: "owner" },
    parents: [{ sha: "a".repeat(64) }]
  };
}

test("repository GraphQL snapshot captures source-native author and timestamp fields", () => {
  assert.ok(REPOSITORY_QUERY.includes("createdAt updatedAt author { login }"));
  assert.ok(REPOSITORY_QUERY.includes("mergeCommit { oid }"));
  assert.ok(REPOSITORY_QUERY.includes("comments(first:100)"));
  assert.ok(REPOSITORY_QUERY.includes("reviews(first:100)"));
  assert.ok(REPOSITORY_QUERY.includes("reviewThreads(first:10)"));
});

test("builds valid root-node-only GraphQL pagination for inline review comments", () => {
  const query = buildCommentReviewPageQuery([{
    parentNumber: 2, source: "thread", kind: "pull_request_review_comment",
    threadId: "thread-node-1", cursor: "inline-cursor", page: 1
  }]);
  assert.ok(query.includes("page0: node(id:$threadId0)"));
  assert.equal(query.includes("repository("), false);
  assert.equal(query.includes("$owner:String!"), false);
});

test("builds repository GraphQL pagination for additional review-thread pages", () => {
  const query = buildCommentReviewPageQuery([{
    parentNumber: 2, source: "pull_request", kind: "review_thread_page",
    cursor: "thread-cursor", page: 1
  }]);
  assert.ok(query.includes("repository(owner:$owner,name:$repo)"));
  assert.ok(query.includes("reviewThreads(first:10,after:$cursor0)"));
});

test("snapshot parser ignores task markers inside workspace dispatch payloads", () => {
  const payload = JSON.stringify({ files: [{ content: "<!-- agent-task:v1 -->\n<!-- /agent-task:v1 -->" }] });
  const dispatch = "<!-- agent-workspace:dispatch:v1 -->\n```json\n" + payload + "\n```";
  assert.deepEqual(parseTaskMetadata(dispatch), { found: false });
  const parsed = parseTaskMetadata(dispatch + "\n" + taskBody());
  assert.equal(parsed.found, true);
  assert.equal(parsed.metadata.integration.pullRequest, 2);
});

test("tracked PR selection includes assistant-authored merged PRs", () => {
  const issues = [{ body: taskBody() }];
  const pullRequests = [
    { number: 2, state: "MERGED", body: "<!-- authored-by:assistant -->" },
    { number: 3, state: "OPEN", body: "human-authored" }
  ];
  assert.deepEqual([...trackedPullRequestNumbers(issues, pullRequests)], [2]);
});

test("captures exact workflow run attempts when task evidence declares runAttempt", async () => {
  const issue = { number: 1, body: taskBody(2) };
  const rest = { actions: {
    listWorkflowRunsForRepo: async () => ({ data: { workflow_runs: [{
      id: RUN_ID, name: "Regression tests", event: "pull_request", head_sha: HEAD,
      status: "completed", conclusion: "failure", created_at: "2026-12-14T14:30:00Z",
      updated_at: "2026-12-14T14:35:00Z", run_attempt: 3, workflow_id: 9, pull_requests: [{ number: 2 }]
    }] } }),
    getWorkflowRunAttempt: async ({ run_id, attempt_number }) => ({ data: {
      id: run_id, run_attempt: attempt_number, name: "Regression tests", event: "pull_request",
      head_sha: HEAD, status: "completed", conclusion: "success",
      created_at: "2026-12-14T14:31:00Z", updated_at: "2026-12-14T14:32:00Z",
      pull_requests: [{ number: 2 }]
    } })
  } };
  const runs = await captureWorkflowRuns(rest, "owner", "repo", [issue]);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].runAttempt, 3);
  assert.deepEqual(runs[0].attempts, [{
    runAttempt: 2, name: "Regression tests", event: "pull_request", headSha: HEAD,
    status: "completed", conclusion: "success", createdAt: "2026-12-14T14:31:00Z",
    updatedAt: "2026-12-14T14:32:00Z", pullRequests: [2]
  }]);
});

test("correlates workspace event run IDs from controller-owned source checkpoints without REST inventory", async () => {
  const task = { checkpoint: { base: HEAD } };
  const event = {
    schemaVersion: 1, taskId: "issue-401", executionId: "exec-401",
    eventId: "evt-401", occurredAt: "2026-12-15T00:14:04Z", runId: String(RUN_ID)
  };
  const body = "<!-- agent-task:v1 -->\n```json\n" + JSON.stringify(task) +
    "\n```\n<!-- /agent-task:v1 -->\n<!-- agent-event:v1 -->\n```json\n" +
    JSON.stringify(event) + "\n```\n<!-- /agent-event:v1 -->";
  const issue = { number: 401, body };
  const calls = [];
  const graphql = async (query, variables) => {
    calls.push({ query, variables });
    assert.ok(query.includes("object(oid:$sha0)"));
    return { repository: { commit0: { checkSuites: { nodes: [{
      status: "COMPLETED", conclusion: "FAILURE", createdAt: "2026-12-15T00:14:07Z",
      updatedAt: "2026-12-15T00:14:10Z", creator: { login: "owner" },
      workflowRun: { databaseId: RUN_ID, event: "issues", runAttempt: 1,
        createdAt: "2026-12-15T00:14:07Z", updatedAt: "2026-12-15T00:14:10Z",
        workflow: { databaseId: 9, name: "Agent workspace" } }
    }], pageInfo: { hasNextPage: false, endCursor: null } } } } };
  };
  const runs = await captureWorkflowRuns(graphql, "owner", "repo", [issue]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].variables.sha0, HEAD);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].id, RUN_ID);
  assert.equal(runs[0].headSha, HEAD);
  assert.equal(runs[0].event, "issues");
  assert.equal(runs[0].status, "completed");
  assert.equal(runs[0].conclusion, "failure");
});

test("validates repository-scoped immutable evidence cache entries", () => {
  const repo = "owner/repo";
  const head = "a".repeat(64);
  const otherHead = "b".repeat(64);
  const empty = createEvidenceCache(null, repo);
  assert.equal(empty.cache.schemaVersion, CACHE_SCHEMA_VERSION);
  assert.equal(empty.cache.repositoryFullName, repo);
  assert.equal(createEvidenceCache({ schemaVersion: CACHE_SCHEMA_VERSION, repositoryFullName: "other/repo", commits: [], workflowRuns: [] }, repo).metrics.invalidCache, 1);
  const commit = { sha: "c".repeat(64), message: "immutable", authoredAt: "2026-12-15T00:00:00Z", committedAt: "2026-12-15T00:00:01Z", parentShas: ["d".repeat(64)] };
  assert.equal(putCommitInventory(empty.cache, 42, head, [commit], null), true);
  assert.equal(getCommitInventory(empty.cache, 42, head).commits[0].sha, commit.sha);
  assert.equal(getCommitInventory(empty.cache, 42, otherHead), null);
  assert.equal(getCommitInventory(empty.cache, 43, head), null);
  const run = { id: 123, name: "Regression tests", event: "pull_request", headSha: head, status: "completed", conclusion: "success", createdAt: "2026-12-15T00:00:00Z", updatedAt: "2026-12-15T00:05:00Z", runAttempt: 2, attempts: [{ runAttempt: 1, status: "completed", conclusion: "failure" }, { runAttempt: 2, status: "completed", conclusion: "success" }] };
  assert.equal(putWorkflowRun(empty.cache, run, [1, 2]), true);
  assert.equal(getWorkflowRun(empty.cache, 123, head, [1]).id, 123);
  assert.equal(getWorkflowRun(empty.cache, 123, head, [3]), null);
  assert.equal(getWorkflowRun(empty.cache, 123, otherHead, [1]), null);
  assert.equal(getWorkflowRun(empty.cache, 123, head, [], false), null);
  assert.equal(putWorkflowRun(empty.cache, { ...run, status: "in_progress", conclusion: null }, [1, 2]), false);
  const bounded = serializeEvidenceCache(empty.cache, 512);
  assert.ok(Buffer.byteLength(bounded.content, "utf8") <= 512);
  assert.ok(bounded.prunedEntries > 0);
});

test("reuses completed event-only workflow evidence from the immutable cache", async () => {
  const task = { checkpoint: { base: HEAD } };
  const event = {
    schemaVersion: 1, taskId: "issue-401", executionId: "exec-401",
    eventId: "evt-401-cache", occurredAt: "2026-12-15T00:14:04Z", runId: String(RUN_ID)
  };
  const body = "<!-- agent-task:v1 -->\n\`\`\`json\n" + JSON.stringify(task) +
    "\n\`\`\`\n<!-- /agent-task:v1 -->\n<!-- agent-event:v1 -->\n\`\`\`json\n" +
    JSON.stringify(event) + "\n\`\`\`\n<!-- /agent-event:v1 -->";
  const issue = { number: 401, body };
  const state = createEvidenceCache(null, "owner/repo");
  let calls = 0;
  const graphql = async () => {
    calls += 1;
    return { repository: { commit0: { checkSuites: { nodes: [{
      status: "COMPLETED", conclusion: "SUCCESS", createdAt: "2026-12-15T00:14:07Z",
      updatedAt: "2026-12-15T00:14:10Z", creator: { login: "owner" },
      workflowRun: { databaseId: RUN_ID, event: "issues", runAttempt: 1,
        createdAt: "2026-12-15T00:14:07Z", updatedAt: "2026-12-15T00:14:10Z",
        workflow: { databaseId: 9, name: "Agent workspace" } }
    }], pageInfo: { hasNextPage: false, endCursor: null } } } } };
  };
  const args = [ "owner", "repo", [issue], [], new Map(), new Map(), null, [], state.cache, state.metrics ];
  const first = await captureWorkflowRuns(graphql, ...args);
  assert.equal(first[0].id, RUN_ID);
  assert.equal(calls, 1);
  const second = await captureWorkflowRuns(async () => { throw new Error("cache hit must not query GraphQL"); }, ...args);
  assert.equal(second[0].id, RUN_ID);
  assert.equal(calls, 1);
  assert.equal(state.metrics.workflowRunHits, 1);
});

test("captures paginated conversation comments, submitted reviews, and inline review-thread comments through GraphQL", async () => {
  const graphCalls = [];
  const comments = (kind, page) => Array.from({ length: page === 1 ? 100 : 1 }, (_, index) => ({
    databaseId: (page - 1) * 100 + index + 1,
    body: kind + " body", createdAt: "2026-12-14T14:30:00Z", author: { login: "owner" }
  }));
  const reviews = page => Array.from({ length: page === 1 ? 100 : 1 }, (_, index) => ({
    databaseId: (page - 1) * 100 + index + 1, body: "review body",
    submittedAt: "2026-12-14T14:30:00Z", state: "COMMENTED", author: { login: "owner" }
  }));
  const inlineComments = page => Array.from({ length: page === 1 ? 10 : 1 }, (_, index) => ({
    databaseId: (page - 1) * 10 + index + 1, body: "inline body",
    createdAt: "2026-12-14T14:30:00Z", author: { login: "owner" }
  }));
  const connection = (nodes, cursor) => ({ nodes, pageInfo: { hasNextPage: true, endCursor: cursor } });
  const issues = [{ number: 1, comments: connection(comments("issue", 1), "issue-next") }];
  const pullRequests = [{
    number: 2,
    comments: connection(comments("pr", 1), "pr-next"),
    reviews: connection(reviews(1), "review-next"),
    reviewThreads: {
      nodes: [{ id: "thread-node-1", comments: connection(inlineComments(1), "inline-next") }],
      pageInfo: { hasNextPage: false, endCursor: null }
    }
  }];
  const graphql = async (query, variables) => {
    graphCalls.push({ query, variables });
    assert.ok(query.includes("page0: issue(number:1)"));
    assert.ok(query.includes("page1: pullRequest(number:2)"));
    assert.ok(query.includes("page2: pullRequest(number:2)"));
    assert.ok(query.includes("page3: node(id:$threadId3)"));
    return {
      repository: {
        page0: { comments: { nodes: comments("issue", 2), pageInfo: { hasNextPage: false, endCursor: null } } },
        page1: { comments: { nodes: comments("pr", 2), pageInfo: { hasNextPage: false, endCursor: null } } },
        page2: { reviews: { nodes: reviews(2), pageInfo: { hasNextPage: false, endCursor: null } } }
      },
      page3: { comments: { nodes: inlineComments(2), pageInfo: { hasNextPage: false, endCursor: null } } }
    };
  };
  const records = await captureCommentReviewRecords(graphql, "owner", "repo", issues, pullRequests);
  assert.equal(records.length, 314);
  assert.equal(graphCalls.length, 1);
  assert.equal(graphCalls[0].variables.cursor0, "issue-next");
  assert.equal(graphCalls[0].variables.cursor1, "pr-next");
  assert.equal(graphCalls[0].variables.cursor2, "review-next");
  assert.equal(graphCalls[0].variables.cursor3, "inline-next");
  assert.equal(graphCalls[0].variables.threadId3, "thread-node-1");
  const submitted = records.find(record => record.kind === "pull_request_review");
  assert.equal(submitted.id, 1);
  assert.equal(submitted.submittedAt, "2026-12-14T14:30:00Z");
  assert.equal(submitted.parentNumber, 2);
  assert.equal(records.filter(record => record.kind === "pull_request_review_comment").length, 11);
});

test("captures PR commits, merge commit, author classification, timestamps, and linked workflow runs", async () => {
  const issue = {
    number: 1,
    title: "Task",
    state: "OPEN",
    body: taskBody(1),
    createdAt: "2026-12-14T14:00:00Z",
    updatedAt: "2026-12-14T14:01:00Z",
    author: { login: "owner" },
    comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }
  };
  const pr = {
    number: 2,
    title: "Implementation",
    state: "MERGED",
    body: "<!-- authored-by:assistant -->",
    createdAt: "2026-12-14T14:02:00Z",
    updatedAt: "2026-12-14T14:10:00Z",
    author: { login: "owner" },
    isDraft: false,
    headRefName: "feature/task",
    headRefOid: HEAD,
    headRepository: { nameWithOwner: "owner/repo" },
    baseRefName: "main",
    baseRefOid: "a".repeat(64),
    mergedAt: "2026-12-14T14:10:00Z",
    mergeCommit: {
      oid: MERGE, message: "merge: correlated work",
      authoredDate: "2026-12-14T14:10:00Z", committedDate: "2026-12-14T14:10:00Z",
      author: { user: { login: "owner" } }, committer: { user: { login: "owner" } },
      parents: { nodes: [{ oid: "a".repeat(64) }, { oid: HEAD }] }
    },
    commits: {
      nodes: [{ commit: {
        oid: HEAD, message: "feat: correlated work",
        authoredDate: "2026-12-14T14:05:00Z", committedDate: "2026-12-14T14:05:00Z",
        author: { user: { login: "owner" } }, committer: { user: { login: "owner" } }
      } }],
      pageInfo: { hasNextPage: false, endCursor: null }
    },
    mergeable: "MERGEABLE",
    reviewDecision: "APPROVED",
    closingIssuesReferences: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    comments: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    reviews: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
    reviewThreads: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } }
  };
  const graphQueries = [];
  const graphql = async (query, variables = {}) => {
    graphQueries.push(query);
    if (query.includes("commit0: object(oid:$sha0)")) {
      return {
        repository: { commit0: { checkSuites: { nodes: [{
          status: "COMPLETED", conclusion: "SUCCESS", createdAt: "2026-12-14T14:06:00Z", updatedAt: "2026-12-14T14:07:00Z",
          creator: { login: "owner" },
          workflowRun: { databaseId: RUN_ID, event: "pull_request", runAttempt: 1,
            createdAt: "2026-12-14T14:06:00Z", updatedAt: "2026-12-14T14:07:00Z",
            workflow: { databaseId: 9, name: "Regression tests" } }
        }], pageInfo: { hasNextPage: false, endCursor: null } } } },
        rateLimit: { remaining: 4800, resetAt: "2026-12-14T15:00:00Z", cost: 2 }
      };
    }
    if (query.includes("pr0: pullRequest(number:2)")) {
      assert.ok(query.includes("commits(first:100,after:$cursor0)"));
      assert.ok(query.includes("parents(first:2)"));
      const secondPage = variables.cursor0 === "cursor-1";
      return {
        repository: {
          pr0: {
            number: 2,
            commits: {
              nodes: [{ commit: {
                oid: secondPage ? "d".repeat(64) : HEAD,
                message: secondPage ? "test: second commit page" : "feat: correlated work",
                authoredDate: secondPage ? "2026-12-14T14:06:00Z" : "2026-12-14T14:05:00Z",
                committedDate: secondPage ? "2026-12-14T14:06:00Z" : "2026-12-14T14:05:00Z",
                author: { user: { login: "owner" } }, committer: { user: { login: "owner" } }
              } }],
              pageInfo: secondPage ? { hasNextPage: false, endCursor: null } : { hasNextPage: true, endCursor: "cursor-1" }
            },
            mergeCommit: {
              oid: MERGE, message: "merge: correlated work",
              authoredDate: "2026-12-14T14:10:00Z", committedDate: "2026-12-14T14:10:00Z",
              author: { user: { login: "owner" } }, committer: { user: { login: "owner" } },
              parents: { nodes: [{ oid: "a".repeat(64) }, { oid: HEAD }] }
            }
          }
        },
        rateLimit: { remaining: 4800, resetAt: "2026-12-14T15:00:00Z", cost: 5 }
      };
    }
    assert.ok(query.includes("author { login }"));
    assert.ok(query.includes("closingIssuesReferences(first:100)"));
    return {
      repository: {
        defaultBranchRef: { name: "main", target: { oid: "a".repeat(64) } },
        issues: { nodes: [issue], pageInfo: { hasNextPage: false, endCursor: null } },
        pullRequests: { nodes: [pr], pageInfo: { hasNextPage: false, endCursor: null } }
      },
      rateLimit: { remaining: 4900, resetAt: "2026-12-14T15:00:00Z", cost: 1 }
    };
  };
  const run = {
    id: RUN_ID,
    name: "Regression tests",
    event: "pull_request",
    head_sha: HEAD,
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-14T14:06:00Z",
    updated_at: "2026-12-14T14:07:00Z",
    run_attempt: 1,
    workflow_id: 9,
    actor: { login: "owner" },
    triggering_actor: { login: "owner" },
    pull_requests: [{ number: 2 }]
  };
  const calls = [];
  const rest = {
    actions: { listWorkflowRunsForRepo: async args => { calls.push(["runs", args]); return { data: { workflow_runs: [run] } }; } }
  };
  const snapshot = await captureRepositorySnapshot({ graphql, rest, owner: "owner", repo: "repo" });
  assert.equal(snapshot.issues[0].createdAt, issue.createdAt);
  assert.equal(snapshot.issues[0].authorLogin, "owner");
  assert.equal(snapshot.pullRequests[0].createdAt, pr.createdAt);
  assert.equal(snapshot.pullRequests[0].authorLogin, "owner");
  assert.equal(snapshot.pullRequests[0].mergeCommitSha, MERGE);
  assert.equal(snapshot.pullRequests[0].commits[0].sha, HEAD);
  assert.equal(snapshot.pullRequests[0].commits.length, 2);
  assert.equal(snapshot.pullRequests[0].commits[0].committedAt, "2026-12-14T14:05:00Z");
  assert.equal(snapshot.pullRequests[0].mergeCommit.sha, MERGE);
  assert.equal(snapshot.comments.length, 0);
  assert.equal(snapshot.workflowRuns[0].id, RUN_ID);
  assert.equal(snapshot.workflowRuns[0].headSha, HEAD);
  assert.equal(snapshot.workflowRuns[0].pullRequests[0], 2);
  assert.equal(snapshot.rateLimit.totalCost, 13);
  assert.equal(snapshot.pullRequests[0].mergeCommit.authoredAt, "2026-12-14T14:10:00Z");
  assert.equal(snapshot.pullRequests[0].mergeCommit.parentShas.length, 2);
  assert.deepEqual(calls, []);
  assert.ok(graphQueries.some(query => query.includes("checkSuites(first:100,after:$cursor0)") && query.includes("workflowRun { databaseId event runAttempt")));
  assert.ok(buildEventCommitsQuery([2]).includes("commits(first:100,after:$cursor0)"));

  const secondQueries = [];
  const second = await captureRepositorySnapshot({
    graphql: async (query, variables) => { secondQueries.push(query); return graphql(query, variables); },
    rest, owner: "owner", repo: "repo", evidenceCache: snapshot.evidenceCache
  });
  assert.equal(second.cacheMetrics.commitHits, 1);
  assert.equal(second.cacheMetrics.workflowRunHits, 1);
  assert.equal(second.rateLimit.totalCost, 1);
  assert.equal(secondQueries.length, 1);
  assert.ok(secondQueries.every(query => !query.includes("commits(first:100") && !query.includes("checkSuites(")));
});

test("batches referenced workflow runs through paginated repository inventories", async () => {
  const checks = Array.from({ length: 101 }, (_, index) => ({
    name: "Regression tests", headSha: HEAD, conclusion: "success", runId: index + 1
  }));
  const issue = {
    number: 1,
    body: "<!-- agent-task:v1 -->\n```json\n" + JSON.stringify({ integration: { checks } }) + "\n```\n<!-- /agent-task:v1 -->"
  };
  const calls = [];
  const rest = { actions: {
    listWorkflowRunsForRepo: async ({ page }) => {
      calls.push(page);
      const start = (page - 1) * 100 + 1;
      const end = Math.min(page * 100, 101);
      return { data: { workflow_runs: Array.from({ length: Math.max(0, end - start + 1) }, (_, index) => ({
        id: start + index, name: "Regression tests", event: "pull_request", head_sha: HEAD,
        status: "completed", conclusion: "success", run_attempt: 1
      })) } };
    }
  } };
  const runs = await captureWorkflowRuns(rest, "owner", "repo", [issue]);
  assert.equal(runs.length, 101);
  assert.deepEqual(calls, [1, 2]);
});

test("paginates PR commit inventories instead of silently truncating at 100", async () => {
  const calls = [];
  const rest = {
    pulls: {
      listCommits: async args => {
        calls.push(args.page);
        const records = Array.from({ length: args.page === 1 ? 100 : 1 }, (_, index) => {
          const number = (args.page - 1) * 100 + index;
          return commitRecord(number.toString(16).padStart(64, "0"), "2026-12-14T14:05:00Z");
        });
        return { data: records };
      }
    }
  };
  const commits = await listPullRequestCommits(rest, "owner", "repo", 2);
  assert.equal(commits.length, 101);
  assert.deepEqual(calls, [1, 2]);
});

})();

test("Regression and UI quality workflows retain canonical required PR check names", () => {
  const regression = fs.readFileSync(path.join(__dirname, "../.github/workflows/test.yml"), "utf8");
  const uiQuality = fs.readFileSync(path.join(__dirname, "../.github/workflows/ui-quality.yml"), "utf8");
  assert.ok(regression.includes("name: Regression tests"));
  assert.ok(regression.includes("pull_request:"));
  assert.ok(uiQuality.includes("name: Deterministic UI quality"));
  assert.ok(uiQuality.includes("pull_request:"));
});

test("task-graph caller delegates to the trusted reusable core without local execution", () => {
  const root = path.resolve(__dirname, "..");
  const caller = fs.readFileSync(path.join(root, ".github/workflows/agent-task-graph.yml"), "utf8");
  const template = fs.readFileSync(path.join(root, ".github/audit-caller-templates/agent-task-graph.yml"), "utf8");
  const core = fs.readFileSync(path.join(root, ".github/workflows/agent-task-graph-core.yml"), "utf8");
  assert.equal(caller, template);
  assert.ok(caller.includes("uses: Afthen/wallet-money-tracker/.github/workflows/agent-task-graph-core.yml@main"));
  assert.ok(caller.includes("caller_event_name: ${{ github.event_name }}"));
  assert.equal(caller.includes("workflow_run:"), false);
  assert.equal(caller.includes("pull_request_target:"), false);
  assert.equal(caller.includes("steps:"), false);
  assert.ok(core.includes("  detect_merge:"));
  assert.ok(core.includes('"rev-list", "--parents", "-n", "1"'));
  assert.ok(core.includes("fields.length > 2"));
  assert.ok(core.includes("needs.detect_merge.outputs.is_merge != 'true'"));
  assert.ok(core.includes("Verify trusted caller workflow definition"));
});

test("structured metadata parser ignores marker examples inside fenced code", () => {
  const body = [
    "Example:",
    "```md",
    "<!-- task:start -->",
    "<!-- task:end -->",
    "```",
    "<!-- task:start -->",
    "```json",
    "{\"schemaVersion\":1}",
    "```",
    "<!-- task:end -->"
  ].join("\n");
  const block = extractTopLevelMarkedBlock(body, "<!-- task:start -->", "<!-- task:end -->");
  assert.ok(block);
  const markedContent = extractMarkedContent(block, "<!-- task:start -->", "<!-- task:end -->");
  const parsed = extractFencedCode(markedContent, "json");
  assert.equal(parsed.ok, true);
  assert.deepEqual(JSON.parse(parsed.content), { schemaVersion: 1 });
});

test("structured metadata parser rejects duplicate, reversed, and unclosed blocks", () => {
  assert.throws(() => extractTopLevelMarkedBlock("<!-- s -->\n<!-- s -->\n<!-- e -->", "<!-- s -->", "<!-- e -->"));
  assert.throws(() => extractTopLevelMarkedBlock("<!-- e -->\n<!-- s -->", "<!-- s -->", "<!-- e -->"));
  assert.equal(extractFencedCode("```json\n{}\n", "json").ok, false);
});

test("structured issue reference scanner ignores fenced and inline code", () => {
  const body = [
    "Closes #12 and fixes (#34).",
    "Do not parse x#56 or #78suffix or #90x.",
    "Inline code `#100` is not a reference.",
    "```text",
    "Superseded by #101",
    "```",
    "Superseded by #102"
  ].join("\n");
  assert.deepEqual(scanIssueReferences(body), [12, 34, 102]);
  assert.deepEqual(scanIssueReferences(body, "superseded by"), [102]);
});

test("commit trailer parser reads the final trailer paragraph and detects duplicates", () => {
  const known = new Set(["Task-Id", "Run-Id"]);
  const parsed = parseKnownTrailers("Run-Id: 123\n\nSubject mentions Run-Id: 456\n\nTask-Id: task-1\nRun-Id: 789", known);
  assert.deepEqual(parsed.values, { "Task-Id": "task-1", "Run-Id": "789" });
  assert.deepEqual(parsed.duplicates, []);
  const duplicate = parseKnownTrailers("Subject\n\nRun-Id: 123\nRun-Id: 456", known);
  assert.deepEqual(duplicate.duplicates, ["Run-Id"]);
});

test("shared identifier validators enforce distinct task and event vocabularies", () => { assert.equal(isValidIdentifier("evt-1"), true); assert.equal(isValidIdentifier("1evt"), true); assert.equal(isValidIdentifier("UPPER"), false); assert.equal(isTaskProfileId("browser-e2e"), true); assert.equal(isTaskProfileId("1browser"), false); assert.equal(isTaskProfileId("browser_e2e"), false); assert.equal(isSha256Digest("a".repeat(64)), true); assert.equal(isSha256Digest("A".repeat(64)), false); assert.equal(isSha256Digest("a".repeat(63)), false); });
test("decimal and SHA validation use exact character and length rules", () => {
  assert.equal(isDecimalInteger("0"), true);
  assert.equal(isDecimalInteger("01"), true);
  assert.equal(isDecimalInteger("1a"), false);
  assert.equal(isHexSha("a".repeat(40)), true);
  assert.equal(isHexSha("g".repeat(40)), false);
  assert.equal(isHexSha("A".repeat(40)), false);
  assert.equal(isHexSha("a".repeat(41)), false);
});

test("task-graph caller retains issue comments and pull-request review lifecycle triggers", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../.github/workflows/agent-task-graph.yml"), "utf8");
  assert.ok(workflow.includes("issue_comment:\n    types: [created, edited, deleted]"));
  assert.ok(workflow.includes("pull_request_review:\n    types: [submitted, edited, dismissed]"));
  assert.ok(workflow.includes("pull_request_review_comment:\n    types: [created, edited, deleted]"));
  assert.ok(workflow.includes("group: agent-task-graph-${{ github.repository }}"));
  assert.equal(workflow.includes("workflow_run:"), false);
  assert.ok(workflow.includes("uses: Afthen/wallet-money-tracker/.github/workflows/agent-task-graph-core.yml@main"));
});

test("classifies primary, secondary, and transient GitHub API failures", () => {
  assert.equal(classifyApiError({ status: 403, message: "API rate limit exceeded", headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1797319978" } }).kind, "primary");
  assert.equal(classifyApiError({ message: "API rate limit already exceeded for site ID installation." }).kind, "primary");
  assert.equal(classifyApiError({ status: 429, message: "Too many requests", headers: { "retry-after": "2" } }).kind, "secondary");
  assert.equal(classifyApiError({ status: 503, message: "Service unavailable" }).kind, "transient");
  assert.equal(classifyApiError({ status: 401, message: "Bad credentials" }).kind, "nonretryable");
});

test("honors Retry-After and uses bounded exponential backoff with deterministic jitter", async () => {
  const delays = [];
  const metrics = {};
  let calls = 0;
  const secondary = await withRateAwareRetry(async () => {
    calls += 1;
    if (calls === 1) throw { status: 429, message: "secondary rate limit", headers: { "retry-after": "2" } };
    return "ok";
  }, { metrics, sleep: async ms => delays.push(ms), now: () => Date.parse("2026-12-15T00:00:00Z"), random: () => 0 });
  assert.equal(secondary, "ok");
  assert.deepEqual(delays, [2000]);
  assert.equal(metrics.retries, 1);

  const transientDelays = [];
  let transientCalls = 0;
  const recovered = await withRateAwareRetry(async () => {
    transientCalls += 1;
    if (transientCalls < 3) throw { status: 503, message: "temporary outage" };
    return "recovered";
  }, { metrics: {}, sleep: async ms => transientDelays.push(ms), now: () => 0, random: () => 0, baseDelayMs: 1000, maxRetries: 3 });
  assert.equal(recovered, "recovered");
  assert.deepEqual(transientDelays, [1000, 2000]);
});

test("defers primary exhaustion with an exact reset time instead of retrying in a loop", async () => {
  const reset = "2026-12-15T00:10:00Z";
  const error = { status: 403, message: "API rate limit exceeded", headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Date.parse(reset) / 1000) } };
  await assert.rejects(
    withRateAwareRetry(async () => { throw error; }, { now: () => Date.parse("2026-12-15T00:00:00Z"), sleep: async () => { throw new Error("must not sleep"); } }),
    caught => caught instanceof RateLimitDeferredError && caught.reason === "primary-rate-limit" && caught.resetAt === new Date(reset).toISOString()
  );
});

test("waits once for a near primary reset and defers long secondary Retry-After values", async () => {
  const nowValue = Date.parse("2026-12-15T00:00:00Z");
  const delays = [];
  let calls = 0;
  const result = await withRateAwareRetry(async () => {
    calls += 1;
    if (calls === 1) throw { status: 403, message: "API rate limit exceeded", headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String((nowValue + 5000) / 1000) } };
    return "after-reset";
  }, { now: () => nowValue, sleep: async ms => delays.push(ms), maxPrimaryWaitMs: 10000 });
  assert.equal(result, "after-reset");
  assert.equal(calls, 2);
  assert.deepEqual(delays, [6000]);

  await assert.rejects(withRateAwareRetry(async () => {
    throw { status: 429, message: "secondary rate limit", headers: { "retry-after": "60" } };
  }, { now: () => nowValue, sleep: async () => { throw new Error("long retry must defer"); }, maxSecondaryWaitMs: 30000 }),
  error => error instanceof RateLimitDeferredError && error.reason === "secondary-rate-limit" && error.retryAfterMs === 60000);
});

test("stops when the retry budget is exhausted and never retries non-rate-limit client errors", async () => {
  const metrics = {};
  let calls = 0;
  await assert.rejects(withRateAwareRetry(async () => {
    calls += 1;
    throw { status: 503, message: "unavailable" };
  }, { metrics, maxRetries: 1, sleep: async () => {}, random: () => 0 }));
  assert.equal(calls, 2);
  assert.equal(metrics.retryBudgetExhausted, 1);
  calls = 0;
  await assert.rejects(withRateAwareRetry(async () => {
    calls += 1;
    throw { status: 401, message: "bad credentials" };
  }, { sleep: async () => { throw new Error("must not retry"); } }));
  assert.equal(calls, 1);
});

test("replays only exact-identity GraphQL query responses when resuming a deferred snapshot", async () => {
  const identity = {
    repositoryFullName: "owner/repo", sourceSha: HEAD, targetBranchSha: OTHER_HEAD,
    eventName: "issues", eventIdentity: "run-123:issues", subjectSha: OTHER_HEAD
  };
  const nowValue = Date.parse("2026-12-15T00:00:00Z");
  const checkpoint = createQueryCheckpoint(null, identity, { now: () => nowValue });
  let calls = 0;
  let checkpointWrites = 0;
  const first = createRateAwareGraphql(async () => {
    calls += 1;
    return { repository: { count: 1 }, rateLimit: { cost: 4, remaining: 996, resetAt: "2026-12-15T01:00:00Z" } };
  }, { checkpoint, identity, now: () => nowValue, onCheckpoint: () => { checkpointWrites += 1; } });
  const query = "query Snapshot($number:Int!){repository{issue(number:$number){id}}}";
  const initial = await first.graphql(query, { number: 7 });
  assert.equal(initial.repository.count, 1);
  assert.equal(checkpoint.schemaVersion, 2);
  assert.equal(checkpoint.subjectSha, identity.subjectSha);
  const serialized = serializeQueryCheckpoint(first.getCheckpoint(false));
  const restoredState = createQueryCheckpoint(JSON.parse(serialized), identity, { now: () => nowValue + 1000 });
  const resumed = createRateAwareGraphql(async () => { throw new Error("exact query response should be replayed"); }, {
    checkpoint: restoredState, identity, now: () => nowValue + 1000
  });
  const replay = await resumed.graphql(query, { number: 7 });
  assert.equal(replay.repository.count, 1);
  assert.equal(replay.rateLimit, undefined);
  assert.equal(calls, 1);
  assert.equal(checkpointWrites, 1);
  assert.equal(resumed.metrics.graphqlCacheHits, 1);
});

test("invalidates completed, stale, or source-mismatched query checkpoints", () => {
  const identity = { repositoryFullName: "owner/repo", sourceSha: HEAD, targetBranchSha: OTHER_HEAD, eventName: "issues", eventIdentity: "run-123:issues" };
  const nowValue = Date.parse("2026-12-15T00:00:00Z");
  const state = createQueryCheckpoint(null, identity, { now: () => nowValue });
  state.entries["a".repeat(64)] = { result: { data: true }, cachedAt: new Date(nowValue).toISOString() };
  const completed = createQueryCheckpoint({ ...state, complete: true }, identity, { now: () => nowValue + 1000 });
  assert.equal(Object.keys(completed.entries).length, 0);
  const wrongSource = createQueryCheckpoint({ ...state, sourceSha: OTHER_HEAD }, identity, { now: () => nowValue + 1000 });
  assert.equal(Object.keys(wrongSource.entries).length, 0);
  const wrongSubject = createQueryCheckpoint({ ...state, subjectSha: HEAD }, identity, { now: () => nowValue + 1000 });
  assert.equal(Object.keys(wrongSubject.entries).length, 0);
  const stale = createQueryCheckpoint({ ...state, createdAt: new Date(nowValue - 2 * 60 * 60 * 1000).toISOString() }, identity, { now: () => nowValue });
  assert.equal(Object.keys(stale.entries).length, 0);
});

test("defers before a new GraphQL query when the remaining budget crosses the safety reserve", async () => {
  const identity = { repositoryFullName: "owner/repo", sourceSha: HEAD, targetBranchSha: OTHER_HEAD, eventName: "issues", eventIdentity: "run-456:issues" };
  const checkpoint = createQueryCheckpoint(null, identity);
  let calls = 0;
  const client = createRateAwareGraphql(async () => {
    calls += 1;
    return { repository: { count: calls }, rateLimit: { cost: 3, remaining: 5, resetAt: "2026-12-15T01:00:00Z" } };
  }, { checkpoint, identity, reserve: 10, now: () => Date.parse("2026-12-15T00:00:00Z"), sleep: async () => {} });
  await client.graphql("query First{repository{id}}", {});
  await assert.rejects(client.graphql("query Second{repository{id}}", {}), error =>
    error instanceof RateLimitDeferredError && error.reason === "budget-reserve"
  );
  assert.equal(calls, 1);
});

test("bounds query-response checkpoints and drops oldest replay entries safely", () => {
  const identity = { repositoryFullName: "owner/repo", sourceSha: HEAD, targetBranchSha: OTHER_HEAD, eventName: "issues", eventIdentity: "run-checkpoint-size:issues" };
  const checkpoint = createQueryCheckpoint(null, identity);
  for (let index = 0; index < 10; index += 1) {
    checkpoint.entries[index.toString(16).padStart(64, "0")] = {
      result: { payload: "x".repeat(1000) },
      cachedAt: new Date().toISOString()
    };
  }
  const serialized = serializeQueryCheckpoint(checkpoint, { maxBytes: 2048 });
  assert.ok(Buffer.byteLength(serialized, "utf8") <= 2048);
  const parsed = JSON.parse(serialized);
  assert.ok(parsed.prunedEntries > 0);
  assert.ok(Object.keys(parsed.entries).length < 10);
});

test("resumes a checkpoint after its recorded rate-limit reset without replaying stale budget state", async () => {
  const identity = { repositoryFullName: "owner/repo", sourceSha: HEAD, targetBranchSha: OTHER_HEAD, eventName: "issues", eventIdentity: "run-789:issues" };
  const nowValue = Date.parse("2026-12-15T00:00:00Z");
  const firstState = createQueryCheckpoint(null, identity, { now: () => nowValue });
  const first = createRateAwareGraphql(async () => ({
    repository: { first: true },
    rateLimit: { cost: 4, remaining: 0, resetAt: new Date(nowValue + 1000).toISOString() }
  }), { checkpoint: firstState, identity, now: () => nowValue });
  await first.graphql("query First{repository{id}}", {});
  const restored = createQueryCheckpoint(JSON.parse(serializeQueryCheckpoint(first.getCheckpoint(false))), identity, { now: () => nowValue + 2000 });
  const delays = [];
  let liveCalls = 0;
  const resumed = createRateAwareGraphql(async () => {
    liveCalls += 1;
    return { repository: { second: true }, rateLimit: { cost: 2, remaining: 998, resetAt: new Date(nowValue + 3600000).toISOString() } };
  }, { checkpoint: restored, identity, now: () => nowValue + 2000, sleep: async ms => delays.push(ms) });
  assert.equal((await resumed.graphql("query First{repository{id}}", {})).repository.first, true);
  assert.equal((await resumed.graphql("query Second{repository{id}}", {})).repository.second, true);
  assert.equal(liveCalls, 1);
  assert.deepEqual(delays, [1000]);
  assert.equal(resumed.metrics.budgetWaits, 1);
});

test("wraps REST workflow-run calls with the same bounded retry policy", async () => {
  let calls = 0;
  const rest = { actions: { async getWorkflowRun() {
    calls += 1;
    if (calls === 1) throw { status: 429, message: "secondary rate limit", headers: { "retry-after": "1" } };
    return { data: { id: 9 }, headers: { "x-ratelimit-remaining": "4999", "x-ratelimit-reset": "1797319978" } };
  } } };
  const wrapped = createRateAwareRest(rest, { sleep: async () => {}, random: () => 0 });
  const result = await wrapped.rest.actions.getWorkflowRun({ owner: "owner", repo: "repo", run_id: 9 });
  assert.equal(result.data.id, 9);
  assert.equal(calls, 2);
  assert.equal(wrapped.metrics.restRetries, 1);
  assert.equal(wrapped.metrics.restRemaining, 4999);

  let reserveCalls = 0;
  const reserveClient = createRateAwareRest({ actions: { async getWorkflowRun() {
    reserveCalls += 1;
    return { data: { id: 10 }, headers: { "x-ratelimit-remaining": "50", "x-ratelimit-reset": "1797319978" } };
  } } }, { restReserve: 100 });
  await reserveClient.rest.actions.getWorkflowRun({});
  await assert.rejects(reserveClient.rest.actions.getWorkflowRun({}), error =>
    error instanceof RateLimitDeferredError && error.reason === "rest-budget-reserve"
  );
  assert.equal(reserveCalls, 1);
});


(() => {
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateAgentEventSnapshot } = require("../scripts/agent-event-audit");
const EFFECTIVE_AT = "2026-12-14T14:24:32Z";
const TRAILER_ACTIVATION_SHA = "a".repeat(64);
const TARGET_MERGE_SHA = "78f2a6ddb90bd39b6008700270d13fb6b76cc226bd028dcb743f1516d209a87c";
const TARGET_HEAD_SHA = "b".repeat(64);
const CUTOFF = "2026-12-16T07:47:56Z";
const targetMetadata = { taskId:"issue-442", executionId:"exec-api-budget-442-pr-open", eventId:"evt-pr-api-budget-442-open", occurredAt:"2026-12-15T07:57:57Z", runId:null };
const leaseWorkflowMetadata = { taskId:"issue-477", executionId:"exec-lease-defaults-477-pr-open", eventId:"evt-lease-defaults-477-pr-opened", occurredAt:"2026-12-15T22:15:49Z", runId:null };
function eventBody(metadata) { return "<!-- authored-by:assistant -->\n<!-- agent-event:v1 -->\n```json\n" + JSON.stringify({ schemaVersion: 2, ...metadata }, null, 2) + "\n```\n<!-- /agent-event:v1 -->"; }
function trailerMessage(m) {
  return ["merge: activate commit trailer enforcement", "", "Task-Id: "+m.taskId, "Execution-Id: "+m.executionId, "Event-Id: "+m.eventId, "Occurred-At: "+m.occurredAt].join("\n");
}
function pr(number, metadata, values={}) {
  const createdAt=metadata.occurredAt, headSha=values.headSha || (number===437 ? TRAILER_ACTIVATION_SHA : TARGET_HEAD_SHA);
  return {number,title:"PR #"+number,state:"closed",createdAt,updatedAt:values.mergedAt||createdAt,authorLogin:"owner",body:eventBody(metadata),headSha,headRef:"feature/"+number,mergedAt:values.mergedAt,mergeCommitSha:values.mergeCommitSha,mergeCommit:{sha:values.mergeCommitSha,committedAt:values.committedAt,message:values.mergeMessage},commits:[{sha:headSha,message:"implementation commit without optional trailers",committedAt:values.headCommittedAt||createdAt,authoredAt:values.headCommittedAt||createdAt,authorLogin:"owner",committerLogin:"owner",parentShas:["9469259d19751ce3edd4087f4c07aca6f6600f982ae22a9d65670f826ac1cc17"]}]};
}
function fixture() {
  const activation={number:380,title:"M-11 source event activation",state:"closed",createdAt:"2026-12-14T14:00:54Z",updatedAt:EFFECTIVE_AT,authorLogin:"owner",body:"<!-- authored-by:assistant -->",headSha:"c".repeat(64),mergedAt:EFFECTIVE_AT,mergeCommitSha:"d".repeat(64),mergeCommit:{sha:"d".repeat(64),committedAt:"2026-12-14T14:24:31Z",message:"initial activation"},commits:[]};
  const trailerPr={taskId:"issue-437",executionId:"exec-437-pr",eventId:"evt-437-pr",occurredAt:"2026-12-14T14:41:00Z",runId:null};
  const trailerMerge={taskId:"issue-437",executionId:"exec-437-merge",eventId:"evt-437-merge",occurredAt:"2026-12-14T14:42:01Z",runId:null};
  const trailer=pr(437,trailerPr,{mergedAt:"2026-12-14T14:42:03Z",mergeCommitSha:"e".repeat(64),committedAt:"2026-12-14T14:42:02Z",mergeMessage:trailerMessage(trailerMerge),headCommittedAt:"2026-12-14T14:41:30Z"});
  const target=pr(445,targetMetadata,{mergedAt:"2026-12-15T08:41:26Z",mergeCommitSha:TARGET_MERGE_SHA,committedAt:"2026-12-15T08:41:26Z",mergeMessage:"GitHub-created merge commit without event trailers",headCommittedAt:"2026-12-15T08:00:00Z"});
  const rulesSnapshot=pr(454,{taskId:"issue-112",executionId:"exec-m11-core-rules-sync-wallet-454",eventId:"evt-m11-core-rules-sync-wallet-454",occurredAt:"2026-12-15T11:04:00Z",runId:null},{mergedAt:"2026-12-15T11:13:31Z",mergeCommitSha:"c9109498b324d8028cd1785c03bee93e0ab3dd04ba9b54ba584b3483bc42a5a4",committedAt:"2026-12-15T11:13:31Z",mergeMessage:"GitHub-created merge commit without event trailers",headCommittedAt:"2026-12-15T11:10:00Z"});
  const localContract=pr(457,{taskId:"issue-112",executionId:"exec-m11-wallet-local-contract-457",eventId:"evt-m11-wallet-local-contract-457",occurredAt:"2026-12-15T11:15:20Z",runId:null},{mergedAt:"2026-12-15T11:18:21Z",mergeCommitSha:"5650f7af469d969ac58a0bded55dda0778833bd4486bef3c653fa02cad771380",committedAt:"2026-12-15T11:18:20Z",mergeMessage:"GitHub-created merge commit without event trailers",headCommittedAt:"2026-12-15T11:17:00Z"});
  const auditRemediation=pr(460,{taskId:"issue-459",executionId:"exec-m11-remediation-459",eventId:"evt-m11-remediation-459-pr-open",occurredAt:"2026-12-15T11:50:21Z",runId:null},{mergedAt:"2026-12-15T12:01:42Z",mergeCommitSha:"9b243499c3ee97217f91d185082a559ee67b1a3e69a87c09d936c698d4ed4c01",committedAt:"2026-12-15T12:01:42Z",mergeMessage:"GitHub-created merge commit without event trailers",headCommittedAt:"2026-12-15T12:00:00Z"});
  const workflowIsolation=pr(461,{taskId:"issue-459",executionId:"exec-audit-workflow-isolation-459",eventId:"evt-audit-workflow-isolation-pr-open",occurredAt:"2026-12-15T12:09:12Z",runId:null},{mergedAt:"2026-12-15T12:40:11Z",mergeCommitSha:"9044f62839870ba21ddb3fe655cf869d3b6726b5017ee9cbb3a7aace3af02bb0",committedAt:"2026-12-15T12:40:10Z",mergeMessage:"GitHub-created merge commit without event trailers",headCommittedAt:"2026-12-15T12:30:00Z"});
  const provenanceMergeMetadata={taskId:"issue-459",executionId:"exec-pr461-provenance-remediation-459",eventId:"evt-pr461-provenance-remediation-open",occurredAt:"2026-12-15T12:45:45Z",runId:null};
  const provenanceMerge=pr(462,provenanceMergeMetadata,{mergedAt:"2026-12-15T12:57:21Z",mergeCommitSha:"12a2d1e235bddb006bcd1815c5fc684f5c7c24b23b503c3f893dd0374d1e4ec8",committedAt:"2026-12-15T12:57:20Z",mergeMessage:trailerMessage(provenanceMergeMetadata),headCommittedAt:"2026-12-15T12:50:00Z"});
  const leaseWorkflow=pr(477,leaseWorkflowMetadata,{mergedAt:"2026-12-15T22:26:03Z",mergeCommitSha:"f0f949967a3ac277863899a80e349cadb2fb368726eeee4bf7cdfff0be1f9dca",committedAt:"2026-12-15T22:26:03Z",mergeMessage:"GitHub-created merge commit without event trailers",headCommittedAt:"2026-12-15T22:25:00Z"});
  const bootstrapMetadata={taskId:"issue-490",executionId:"exec-490-event-correlation",eventId:"evt-pr-491-opened",occurredAt:"2026-12-16T00:48:51Z",runId:null,recordedAt:"2026-12-16T00:54:10Z"};
  const bootstrap=pr(491,bootstrapMetadata,{mergedAt:"2026-12-16T01:00:22Z",mergeCommitSha:"41e83c8887d65aef82a5d5eeec9845d0505ce9276c5e5d747872b031e5359527",committedAt:"2026-12-16T01:00:21Z",mergeMessage:"GitHub-created bootstrap merge commit without event trailers",headCommittedAt:"2026-12-16T00:54:04Z"});
  const digitalRowMetadata={taskId:"issue-521",executionId:"exec-521-aligned-digital-row-pr-open",eventId:"evt-521-digital-row-pr-updated",occurredAt:"2026-12-16T06:52:53Z",runId:null,recordedAt:"2026-12-16T07:21:36Z"};
  const digitalRow=pr(524,digitalRowMetadata,{headSha:"47c9718bf4ec55d5568b645b821bd99155f18fbc0de36261b2dbf57f38f66314",mergedAt:"2026-12-16T07:47:56Z",mergeCommitSha:"f5a41899431d994d9129f9b24d94820cb1954bc841aa5e51e5d67354176492bc",committedAt:"2026-12-16T07:47:56Z",mergeMessage:"feat: align Digital reconciliation row with cash denominations",headCommittedAt:"2026-12-16T07:26:50Z"});
  return {repositoryFullName:"Afthen/wallet-money-tracker",defaultBranch:"main",targetBranchSha:digitalRow.mergeCommitSha,issues:[],pullRequests:[activation,trailer,target,rulesSnapshot,localContract,auditRemediation,workflowIsolation,provenanceMerge,leaseWorkflow,bootstrap,digitalRow],comments:[],workflowRuns:[]};
}
function fixtureWithSchemaV3Merge() {
  const snapshot=fixture();
  const metadata={schemaVersion:3,taskId:"issue-591",executionId:"exec-commit-run-correlation-591",eventId:"evt-pr-592-created-20261218",runId:null};
  const newline=String.fromCharCode(10), fence=String.fromCharCode(96).repeat(3);
  const body="<!-- authored-by:assistant -->"+newline+"<!-- agent-event:v1 -->"+newline+
    fence+"json"+newline+JSON.stringify(metadata,null,2)+newline+fence+newline+"<!-- /agent-event:v1 -->";
  snapshot.pullRequests.push({
    number:592,title:"Commit/run correlation",state:"closed",createdAt:"2026-12-18T11:51:32Z",
    updatedAt:"2026-12-18T11:56:59Z",authorLogin:"owner",body,headSha:"43a8288cadd63abad0420f3e90beeb95e9d9ced5c3f0dfc2282f8bc602d0e84e",
    headRef:"fix/commit-run-time-correlation",mergedAt:"2026-12-18T11:56:59Z",
    mergeCommitSha:"98c4897509bbbdc7845784bcd5d9cca80286717c065593a2697cdebfd052bfff",
    mergeCommit:{sha:"98c4897509bbbdc7845784bcd5d9cca80286717c065593a2697cdebfd052bfff",
      committedAt:"2026-12-18T11:56:58Z",message:"GitHub-created merge commit without event trailers"},
    commits:[
      {sha:"f08f898f8d79f04da7f466be5684e6dfc18108f4d871bf987ae4456406714ccf",message:"fix: workflow-produced commit timing",committedAt:"2026-12-18T11:51:25Z",authoredAt:"2026-12-18T11:51:25Z",authorLogin:"owner",committerLogin:"owner",parentShas:[TRAILER_ACTIVATION_SHA]},
      {sha:"4de8bf5000a1f189189884ea8910429010fe03a75c31969ce7b064542b6fb5bf",message:"test: workflow-produced commit timing",committedAt:"2026-12-18T11:51:28Z",authoredAt:"2026-12-18T11:51:28Z",authorLogin:"owner",committerLogin:"owner",parentShas:[TRAILER_ACTIVATION_SHA]},
      {sha:"0339cfe8499f17bbb84a3b6a81de84c08a5a8368e31bb885e793a6ed8d36ec73",message:"fix: commit run correlation",committedAt:"2026-12-18T11:53:44Z",authoredAt:"2026-12-18T11:53:44Z",authorLogin:"owner",committerLogin:"owner",parentShas:[TRAILER_ACTIVATION_SHA]},
      {sha:"43a8288cadd63abad0420f3e90beeb95e9d9ced5c3f0dfc2282f8bc602d0e84e",message:"test: commit run correlation",committedAt:"2026-12-18T11:53:46Z",authoredAt:"2026-12-18T11:53:46Z",authorLogin:"owner",committerLogin:"owner",parentShas:[TRAILER_ACTIVATION_SHA]}
    ]
  });
  const reconciliationMetadata={schemaVersion:3,taskId:"issue-528",executionId:"exec-528-reconciliation-confirmation-current-main",eventId:"evt-528-reconciliation-confirmation-current-main",runId:null};
  const reconciliationBody="<!-- authored-by:assistant -->"+newline+"<!-- agent-event:v1 -->"+newline+
    fence+"json"+newline+JSON.stringify(reconciliationMetadata,null,2)+newline+fence+newline+"<!-- /agent-event:v1 -->";
  snapshot.pullRequests.push({
    number:528,title:"Apply counted balances when reconciliation is confirmed",state:"closed",
    createdAt:"2026-12-19T08:57:10Z",updatedAt:"2026-12-19T09:10:15Z",authorLogin:"owner",
    body:reconciliationBody,headSha:"785f853cc50b2dada2d2a5f621dadef1b6a4b51c77b260870df7878a4c1b8318",
    headRef:"feat/528-confirm-cash-reconciliation-current-main",mergedAt:"2026-12-19T09:10:15Z",
    mergeCommitSha:"1f1c9c9e165535cbe89be486257e28c866c389a6cb8acb781372fc9d1aaad0f2",
    mergeCommit:{sha:"1f1c9c9e165535cbe89be486257e28c866c389a6cb8acb781372fc9d1aaad0f2",
      committedAt:"2026-12-19T09:10:15Z",message:"GitHub-created squash commit without event trailers"},
    commits:[
      {sha:"785f853cc50b2dada2d2a5f621dadef1b6a4b51c77b260870df7878a4c1b8318",message:"test: cover physical cash reconciliation confirmation",
        committedAt:"2026-12-19T09:04:08Z",authoredAt:"2026-12-19T09:04:08Z",authorLogin:"owner",committerLogin:"owner",parentShas:[TRAILER_ACTIVATION_SHA]}
    ]
  });
  const branchMetadata={schemaVersion:3,taskId:"issue-492",executionId:"exec-492-state-ref-classification",eventId:"evt-492-open-pr",runId:null};
  const branchBody="<!-- authored-by:assistant -->"+newline+"<!-- agent-event:v1 -->"+newline+
    fence+"json"+newline+JSON.stringify(branchMetadata,null,2)+newline+fence+newline+"<!-- /agent-event:v1 -->";
  snapshot.pullRequests.push({
    number:683,title:"fix: classify state-only registry refs in branch lifecycle audit",state:"closed",
    createdAt:"2026-12-20T00:36:18Z",updatedAt:"2026-12-20T02:08:53Z",authorLogin:"owner",body:branchBody,
    headSha:"2a877eb7cc73d85161166e8294f02b97efb477325e0b67da7f72498fa2a340f7",
    headRef:"fix/492-system-state-ref-classification",mergedAt:"2026-12-20T02:08:51Z",
    mergeCommitSha:"6f466ec21ebe75e1b5e28ccf0a4b8c33b92e9deb045dc93578998df772a1deaf",
    mergeCommit:{sha:"6f466ec21ebe75e1b5e28ccf0a4b8c33b92e9deb045dc93578998df772a1deaf",committedAt:"2026-12-20T02:08:50Z",message:"fix: classify state-only registry refs in branch lifecycle audit (#683)"},
    commits:[
      {sha:"cda2b29cdde2380ae9c557b2c9f02ca0cb8a59adab7f721ff4b121300f189730",message:"fix: classify state-only registry refs outside branch cleanup\n\nTask-ID: issue-492\nExecution-ID: exec-492-state-ref-classification\nEvent-ID: evt-492-system-state-report",committedAt:"2026-12-20T00:35:54Z",authoredAt:"2026-12-20T00:35:54Z",authorLogin:"owner",committerLogin:"owner",parentShas:[TRAILER_ACTIVATION_SHA]},
      {sha:"2a877eb7cc73d85161166e8294f02b97efb477325e0b67da7f72498fa2a340f7",message:"test: enforce state-only registry ref classification\n\nTask-ID: issue-492\nExecution-ID: exec-492-state-ref-classification\nEvent-ID: evt-492-state-ref-tests",committedAt:"2026-12-20T00:35:56Z",authoredAt:"2026-12-20T00:35:56Z",authorLogin:"owner",committerLogin:"owner",parentShas:["cda2b29cdde2380ae9c557b2c9f02ca0cb8a59adab7f721ff4b121300f189730"]}
    ]
  });
  const remediationMetadata={schemaVersion:3,taskId:"issue-492",executionId:"exec-492-pr-683-event-remediation",eventId:"evt-492-pr-683-remediation-pr-open",runId:null};
  const remediationBody="<!-- authored-by:assistant -->"+newline+"<!-- agent-event:v1 -->"+newline+
    fence+"json"+newline+JSON.stringify(remediationMetadata,null,2)+newline+fence+newline+"<!-- /agent-event:v1 -->";
  snapshot.pullRequests.push({
    number:684,title:"fix: preserve exact event provenance for PR 683 merge",state:"closed",
    createdAt:"2026-12-20T02:14:26Z",updatedAt:"2026-12-20T02:23:50Z",authorLogin:"owner",body:remediationBody,
    headSha:"8b85b7cbea802d18eeb4ee192451b86ca0e904ab6b27a5abfb54153d0609cbba",
    headRef:"fix/492-pr-683-event-remediation",mergedAt:"2026-12-20T02:23:48Z",
    mergeCommitSha:"f287a8a7c686741f70fc6c99da2ebefabcb60d15e340de344dd273334b8d8617",
    mergeCommit:{sha:"f287a8a7c686741f70fc6c99da2ebefabcb60d15e340de344dd273334b8d8617",committedAt:"2026-12-20T02:23:47Z",message:"fix: preserve exact event provenance for PR 683 merge\n\nPart of #492. Bind the immutable PR #683 merge commit to its exact timestamp-free source event.\n\nTask-ID: issue-492\nExecution-ID: exec-492-pr-683-event-remediation\nEvent-ID: evt-492-pr-683-remediation-pr-open"},
    commits:[
      {sha:"d57ca3da88d26db5a94fba47d7c8f8f1fc98f2c350352a1b9d84890674697527",message:"fix: allowlist exact event record for merged PR 683\n\nTask-ID: issue-492\nExecution-ID: exec-492-pr-683-event-remediation\nEvent-ID: evt-492-pr-683-merge-record",committedAt:"2026-12-20T02:13:27Z",authoredAt:"2026-12-20T02:13:27Z",authorLogin:"owner",committerLogin:"owner",parentShas:["6f466ec21ebe75e1b5e28ccf0a4b8c33b92e9deb045dc93578998df772a1deaf"]},
      {sha:"1d143c8ecab86fdb1f60f8f69ed806a23459864e15af647354971f5775cffbff",message:"docs: bind PR 683 merge to its immutable source event\n\nTask-ID: issue-492\nExecution-ID: exec-492-pr-683-event-remediation\nEvent-ID: evt-492-pr-683-merge-record",committedAt:"2026-12-20T02:13:34Z",authoredAt:"2026-12-20T02:13:34Z",authorLogin:"owner",committerLogin:"owner",parentShas:["d57ca3da88d26db5a94fba47d7c8f8f1fc98f2c350352a1b9d84890674697527"]},
      {sha:"7a7184b980431ecd80f0eae81d098a242938a7bd06200ec49d76cbd25df5fb08",message:"test: verify PR 683 exact merge remediation allowlist\n\nTask-ID: issue-492\nExecution-ID: exec-492-pr-683-event-remediation\nEvent-ID: evt-492-pr-683-remediation-tests",committedAt:"2026-12-20T02:13:40Z",authoredAt:"2026-12-20T02:13:40Z",authorLogin:"owner",committerLogin:"owner",parentShas:["1d143c8ecab86fdb1f60f8f69ed806a23459864e15af647354971f5775cffbff"]},
      {sha:"0cf044b380b54e1e94e1852b56f36d0016b14441fbd134c4c1bb21ee7dfb8f9d",message:"test: cover exact event remediation for merged PR 683\n\nTask-ID: issue-492\nExecution-ID: exec-492-pr-683-event-remediation\nEvent-ID: evt-492-pr-683-snapshot-tests",committedAt:"2026-12-20T02:14:02Z",authoredAt:"2026-12-20T02:14:02Z",authorLogin:"owner",committerLogin:"owner",parentShas:["7a7184b980431ecd80f0eae81d098a242938a7bd06200ec49d76cbd25df5fb08"]},
      {sha:"2613056784ce37f03e3b17ee6867ef35a6a6c36159a5046fe98dd98d91b2277f",message:"test: clarify exact merge remediation coverage\n\nTask-ID: issue-492\nExecution-ID: exec-492-pr-683-event-remediation\nEvent-ID: evt-492-pr-683-remediation-tests",committedAt:"2026-12-20T02:14:11Z",authoredAt:"2026-12-20T02:14:11Z",authorLogin:"owner",committerLogin:"owner",parentShas:["0cf044b380b54e1e94e1852b56f36d0016b14441fbd134c4c1bb21ee7dfb8f9d"]},
      {sha:"8b85b7cbea802d18eeb4ee192451b86ca0e904ab6b27a5abfb54153d0609cbba",message:"test: bind PR 683 source commit to its exact parent SHA\n\nTask-ID: issue-492\nExecution-ID: exec-492-pr-683-event-remediation\nEvent-ID: evt-492-pr-683-parent-sha-fixture",committedAt:"2026-12-20T02:22:22Z",authoredAt:"2026-12-20T02:22:22Z",authorLogin:"owner",committerLogin:"owner",parentShas:["2613056784ce37f03e3b17ee6867ef35a6a6c36159a5046fe98dd98d91b2277f"]}
    ]
  });
  snapshot.targetBranchSha="f287a8a7c686741f70fc6c99da2ebefabcb60d15e340de344dd273334b8d8617";
  return snapshot;
}
function postMigrationManifest(overrides={}) {
  return manifest({
    postMigrationRemediations:[{
      pullRequest:592,
      mergeCommitSha:"98c4897509bbbdc7845784bcd5d9cca80286717c065593a2697cdebfd052bfff",
      reason:"Owner-authorized exact-PR/exact-SHA history-preserving remediation. Preserve the immutable merge commit and bind it to the existing timestamp-free schemaVersion 3 PR event.",
      source:"pull-request-event-record",
      eventMetadata:{schemaVersion:3,taskId:"issue-591",executionId:"exec-commit-run-correlation-591",eventId:"evt-pr-592-created-20261218",runId:null}
    },{
      pullRequest:528,
      mergeCommitSha:"1f1c9c9e165535cbe89be486257e28c866c389a6cb8acb781372fc9d1aaad0f2",
      reason:"Owner-authorized exact-PR/exact-SHA history-preserving remediation. Preserve the immutable GitHub squash merge commit and bind it only to PR #528's existing timestamp-free schemaVersion 3 source event.",
      source:"pull-request-event-record",
      eventMetadata:{schemaVersion:3,taskId:"issue-528",executionId:"exec-528-reconciliation-confirmation-current-main",eventId:"evt-528-reconciliation-confirmation-current-main",runId:null}
    },{
      pullRequest:683,
      mergeCommitSha:"6f466ec21ebe75e1b5e28ccf0a4b8c33b92e9deb045dc93578998df772a1deaf",
      reason:"Owner-authorized exact-PR/exact-SHA history-preserving remediation. Preserve the immutable GitHub squash merge commit and bind it only to PR #683's existing timestamp-free schemaVersion 3 source event.",
      source:"pull-request-event-record",
      eventMetadata:{schemaVersion:3,taskId:"issue-492",executionId:"exec-492-state-ref-classification",eventId:"evt-492-open-pr",runId:null}
    },{
      pullRequest:684,
      mergeCommitSha:"f287a8a7c686741f70fc6c99da2ebefabcb60d15e340de344dd273334b8d8617",
      reason:"Owner-authorized exact-PR/exact-SHA history-preserving remediation. Preserve the immutable GitHub squash merge commit and bind it only to PR #684's existing timestamp-free schemaVersion 3 source event. The merge message used non-canonical trailer casing, so the immutable commit remains unchanged.",
      source:"pull-request-event-record",
      eventMetadata:{schemaVersion:3,taskId:"issue-492",executionId:"exec-492-pr-683-event-remediation",eventId:"evt-492-pr-683-remediation-pr-open",runId:null}
    }],
    ...overrides
  });
}
function manifest(overrides={}) {
  const records = [
    {pullRequest:445,mergeCommitSha:TARGET_MERGE_SHA,reason:"Owner-directed remediation; preserve original merge commit.",source:"pull-request-event-record",eventMetadata:{...targetMetadata}},
    {pullRequest:454,mergeCommitSha:"c9109498b324d8028cd1785c03bee93e0ab3dd04ba9b54ba584b3483bc42a5a4",reason:"Owner-directed remediation; preserve original merge commit.",source:"pull-request-event-record",eventMetadata:{taskId:"issue-112",executionId:"exec-m11-core-rules-sync-wallet-454",eventId:"evt-m11-core-rules-sync-wallet-454",occurredAt:"2026-12-15T11:04:00Z",runId:null}},
    {pullRequest:457,mergeCommitSha:"5650f7af469d969ac58a0bded55dda0778833bd4486bef3c653fa02cad771380",reason:"Owner-directed remediation; preserve original merge commit.",source:"pull-request-event-record",eventMetadata:{taskId:"issue-112",executionId:"exec-m11-wallet-local-contract-457",eventId:"evt-m11-wallet-local-contract-457",occurredAt:"2026-12-15T11:15:20Z",runId:null}},
    {pullRequest:460,mergeCommitSha:"9b243499c3ee97217f91d185082a559ee67b1a3e69a87c09d936c698d4ed4c01",reason:"Owner-directed remediation; preserve original merge commit.",source:"pull-request-event-record",eventMetadata:{taskId:"issue-459",executionId:"exec-m11-remediation-459",eventId:"evt-m11-remediation-459-pr-open",occurredAt:"2026-12-15T11:50:21Z",runId:null}},
    {pullRequest:461,mergeCommitSha:"9044f62839870ba21ddb3fe655cf869d3b6726b5017ee9cbb3a7aace3af02bb0",reason:"Owner-directed remediation; preserve original merge commit.",source:"pull-request-event-record",eventMetadata:{taskId:"issue-459",executionId:"exec-audit-workflow-isolation-459",eventId:"evt-audit-workflow-isolation-pr-open",occurredAt:"2026-12-15T12:09:12Z",runId:null}},
    {pullRequest:477,mergeCommitSha:"f0f949967a3ac277863899a80e349cadb2fb368726eeee4bf7cdfff0be1f9dca",reason:"Owner-directed remediation; preserve original merge commit.",source:"pull-request-event-record",eventMetadata:{taskId:"issue-477",executionId:"exec-lease-defaults-477-pr-open",eventId:"evt-lease-defaults-477-pr-opened",occurredAt:"2026-12-15T22:15:49Z",runId:null}},
    {pullRequest:491,mergeCommitSha:"41e83c8887d65aef82a5d5eeec9845d0505ce9276c5e5d747872b031e5359527",reason:"Standing owner-authorized governance bootstrap exception; preserve immutable merge commit and bind to exact PR event.",source:"pull-request-event-record",eventMetadata:{taskId:"issue-490",executionId:"exec-490-event-correlation",eventId:"evt-pr-491-opened",occurredAt:"2026-12-16T00:48:51Z",runId:null,recordedAt:"2026-12-16T00:54:10Z"}},
    {pullRequest:524,mergeCommitSha:"f5a41899431d994d9129f9b24d94820cb1954bc841aa5e51e5d67354176492bc",reason:"Owner-authorized exact-PR/exact-SHA history-preserving remediation; retain immutable GitHub squash merge and bind only to the existing source-native PR event.",source:"pull-request-event-record",eventMetadata:{taskId:"issue-521",executionId:"exec-521-aligned-digital-row-pr-open",eventId:"evt-521-digital-row-pr-updated",occurredAt:"2026-12-16T06:52:53Z",runId:null,recordedAt:"2026-12-16T07:21:36Z"}}
  ];
  return {schemaVersion:1,authorization:"owner-directed-history-preserving-remediation",cutoffAt:CUTOFF,remediations:records,...overrides};
}
test("accepts an exact PR-event mirror in its own merge commit trailers",()=>{
  const result=validateAgentEventSnapshot(fixture(),manifest());
  assert.equal(result.ok,true,result.errors.join("\\n"));
  assert.equal(result.errors.some(error=>error.includes("duplicates eventId evt-pr461-provenance-remediation-open")),false);
});

test("rejects a same-PR merge trailer that reuses the event ID with different metadata",()=>{
  const snapshot=fixture();
  const merged=snapshot.pullRequests.find(item=>item.number===462);
  merged.mergeCommit.message=trailerMessage({...targetMetadata,eventId:"evt-pr461-provenance-remediation-open"});
  const result=validateAgentEventSnapshot(snapshot,manifest());
  assert.ok(result.errors.some(error=>error.includes("duplicates eventId evt-pr461-provenance-remediation-open")));
});

test("accepts an exact history-preserving remediation bound to the PR event record",()=>{
  const result=validateAgentEventSnapshot(fixture(),manifest());
  assert.equal(result.ok,true,result.errors.join("\n"));
  assert.equal(result.remediationsApplied,8);
});
test("accepts an exact timestamp-free schema-v3 remediation for the immutable PR #592 merge commit",()=>{
  const result=validateAgentEventSnapshot(fixtureWithSchemaV3Merge(),postMigrationManifest());
  assert.equal(result.ok,true,result.errors.join("\\n"));
  assert.equal(result.remediationsApplied,12);

  const wrongSha=postMigrationManifest();
  wrongSha.postMigrationRemediations[0].mergeCommitSha="a".repeat(64);
  const shaResult=validateAgentEventSnapshot(fixtureWithSchemaV3Merge(),wrongSha);
  assert.ok(shaResult.errors.some(error=>error.includes("not allowlisted for this exact PR and merge SHA")));

  const wrong528Sha=postMigrationManifest();
  wrong528Sha.postMigrationRemediations[1].mergeCommitSha="b".repeat(64);
  const wrong528ShaResult=validateAgentEventSnapshot(fixtureWithSchemaV3Merge(),wrong528Sha);
  assert.ok(wrong528ShaResult.errors.some(error=>error.includes("not allowlisted for this exact PR and merge SHA")));

  const wrongIdentity=postMigrationManifest();
  wrongIdentity.postMigrationRemediations[0].eventMetadata.eventId="evt-wrong";
  const identityResult=validateAgentEventSnapshot(fixtureWithSchemaV3Merge(),wrongIdentity);
  assert.ok(identityResult.errors.some(error=>error.includes("remediation metadata does not exactly match")));

  const injectedTime=postMigrationManifest();
  injectedTime.postMigrationRemediations[0].eventMetadata.occurredAt="2026-12-18T11:56:58Z";
  const timeResult=validateAgentEventSnapshot(fixtureWithSchemaV3Merge(),injectedTime);
  assert.ok(timeResult.errors.some(error=>error.includes("timestamp-free schemaVersion 3")));

  const manualCutoff=postMigrationManifest({postMigrationRemediationCutoffAt:"2026-12-18T11:56:59Z"});
  const cutoffResult=validateAgentEventSnapshot(fixtureWithSchemaV3Merge(),manualCutoff);
  assert.ok(cutoffResult.errors.some(error=>error.includes("must not duplicate source-native merge timestamps")));
});

test("rejects bootstrap remediation when recordedAt or exact merge SHA differs",()=>{
  const changedTime=manifest();
  changedTime.remediations.find(item=>item.pullRequest===491).eventMetadata.recordedAt="2026-12-16T00:55:10Z";
  const timeResult=validateAgentEventSnapshot(fixture(),changedTime);
  assert.ok(timeResult.errors.some(error=>error.includes("remediation metadata does not exactly match")));

  const changedSha=manifest();
  changedSha.remediations.find(item=>item.pullRequest===491).mergeCommitSha="a".repeat(64);
  const shaResult=validateAgentEventSnapshot(fixture(),changedSha);
  assert.ok(shaResult.errors.some(error=>error.includes("not allowlisted for this exact historical PR and merge SHA")));
});
test("binds every remediated PR to its exact source-native event metadata and immutable merge SHA",()=>{
  const snapshot=fixture(), value=manifest();
  const expected=new Map([
    [454,["c9109498b324d8028cd1785c03bee93e0ab3dd04ba9b54ba584b3483bc42a5a4","evt-m11-core-rules-sync-wallet-454","2026-12-15T11:04:00Z"]],
    [457,["5650f7af469d969ac58a0bded55dda0778833bd4486bef3c653fa02cad771380","evt-m11-wallet-local-contract-457","2026-12-15T11:15:20Z"]],
    [460,["9b243499c3ee97217f91d185082a559ee67b1a3e69a87c09d936c698d4ed4c01","evt-m11-remediation-459-pr-open","2026-12-15T11:50:21Z"]],
    [461,["9044f62839870ba21ddb3fe655cf869d3b6726b5017ee9cbb3a7aace3af02bb0","evt-audit-workflow-isolation-pr-open","2026-12-15T12:09:12Z"]],
    [477,["f0f949967a3ac277863899a80e349cadb2fb368726eeee4bf7cdfff0be1f9dca","evt-lease-defaults-477-pr-opened","2026-12-15T22:15:49Z"]],
    [491,["41e83c8887d65aef82a5d5eeec9845d0505ce9276c5e5d747872b031e5359527","evt-pr-491-opened","2026-12-16T00:48:51Z"]],
    [524,["f5a41899431d994d9129f9b24d94820cb1954bc841aa5e51e5d67354176492bc","evt-521-digital-row-pr-updated","2026-12-16T06:52:53Z"]]
  ]);
  for (const [number,[sha,eventId,occurredAt]] of expected) {
    const source=snapshot.pullRequests.find(item=>item.number===number);
    const record=value.remediations.find(item=>item.pullRequest===number);
    assert.equal(record.mergeCommitSha,sha);
    assert.equal(record.eventMetadata.eventId,eventId);
    assert.equal(record.eventMetadata.occurredAt,occurredAt);
    assert.equal(source.createdAt,occurredAt);
    assert.equal(source.mergeCommitSha,sha);
    assert.equal(source.mergeCommit.committedAt<=CUTOFF,true);
  }
  const result=validateAgentEventSnapshot(snapshot,value);
  assert.equal(result.ok,true,result.errors.join("\\n"));
  assert.equal(result.remediationsApplied,8);
});
test("binds PR 477 remediation to its exact source-native PR-open event record",()=>{
  const record=manifest().remediations.find(item=>item.pullRequest===477);
  assert.deepEqual(record.eventMetadata,leaseWorkflowMetadata);
  assert.equal(record.mergeCommitSha,"f0f949967a3ac277863899a80e349cadb2fb368726eeee4bf7cdfff0be1f9dca");
  assert.equal(record.source,"pull-request-event-record");
});

test("accepts the exact latest affected merge timestamp as the remediation cutoff",()=>{
  const result=validateAgentEventSnapshot(fixture(),manifest());
  assert.equal(CUTOFF,"2026-12-16T07:47:56Z");
  assert.equal(result.ok,true,result.errors.join("\\n"));
});
test("rejects a cutoff that excludes the latest affected merge timestamp",()=>{
  const value=manifest({cutoffAt:"2026-12-15T22:26:02Z"});
  const result=validateAgentEventSnapshot(fixture(),value);
  assert.ok(result.errors.some(error=>error.includes("code-enforced historical cutoff")));
});
test("rejects a changed event identity for every remediated PR",()=>{
  for (const number of [454,457,460,461,477,491,524]) {
    const value=manifest();
    value.remediations.find(item=>item.pullRequest===number).eventMetadata.eventId="evt-forged";
    const result=validateAgentEventSnapshot(fixture(),value);
    assert.ok(result.errors.some(error=>error.includes("PR #"+number+" merge commit") && error.includes("remediation metadata does not exactly match")));
  }
});
test("rejects an unallowlisted PR even when its metadata matches a real event",()=>{
  const value=manifest();
  value.remediations.push({...value.remediations[1],pullRequest:456,mergeCommitSha:"8".repeat(64)});
  const result=validateAgentEventSnapshot(fixture(),value);
  assert.ok(result.errors.some(error=>error.includes("not allowlisted for this exact historical PR and merge SHA")));
});
test("rejects every changed PR #491 event identity field",()=>{
  for (const [field,value] of [
    ["taskId","issue-491-forged"],
    ["executionId","exec-491-forged"],
    ["eventId","evt-pr-491-forged"],
    ["occurredAt","2026-12-16T00:48:52Z"],
    ["runId","123456"],
    ["recordedAt","2026-12-16T00:55:10Z"]
  ]) {
    const candidate=manifest();
    candidate.remediations.find(item=>item.pullRequest===491).eventMetadata[field]=value;
    const result=validateAgentEventSnapshot(fixture(),candidate);
    assert.ok(result.errors.some(error=>error.includes("PR #491 merge commit") && error.includes("remediation metadata does not exactly match")),field+": "+result.errors.join("\\n"));
  }
});
test("rejects a remediation whose merge SHA is not allowlisted",()=>{
  const value=manifest(); value.remediations[0].mergeCommitSha="f".repeat(64);
  const result=validateAgentEventSnapshot(fixture(),value);
  assert.ok(result.errors.some(error=>error.includes("not allowlisted for this exact historical PR and merge SHA")));
});
test("rejects remediation metadata that differs from the PR event metadata",()=>{
  const value=manifest(); value.remediations[0].eventMetadata.eventId="evt-forged";
  const result=validateAgentEventSnapshot(fixture(),value);
  assert.ok(result.errors.some(error=>error.includes("does not exactly match")));
});
test("rejects duplicate remediation entries for the same PR",()=>{
  const value=manifest(); value.remediations.push({...value.remediations[0]});
  const result=validateAgentEventSnapshot(fixture(),value);
  assert.ok(result.errors.some(error=>error.includes("duplicates PR #445")));
});
test("does not let a remediation excuse partial merge trailers",()=>{
  const snapshot=fixture(); snapshot.pullRequests[2].mergeCommit.message+="\n\nTask-Id: issue-442";
  const result=validateAgentEventSnapshot(snapshot,manifest());
  assert.ok(result.errors.some(error=>error.includes("must not use a missing-trailer remediation")));
  assert.ok(result.errors.some(error=>error.includes("incomplete commit trailers")));
});
test("rejects a changed remediation cutoff",()=>{
  const value=manifest({cutoffAt:"2026-12-15T08:41:28Z"});
  const result=validateAgentEventSnapshot(fixture(),value);
  assert.ok(result.errors.some(error=>error.includes("code-enforced historical cutoff")));
});
test("does not exempt an unlisted post-activation merge commit",()=>{
  const snapshot=fixture();
  snapshot.pullRequests.push(pr(446,{taskId:"issue-446",executionId:"exec-446-pr",eventId:"evt-446-pr",occurredAt:"2026-12-15T08:42:00Z",runId:null},{mergedAt:"2026-12-15T08:43:00Z",mergeCommitSha:"9".repeat(64),committedAt:"2026-12-15T08:42:59Z",mergeMessage:"unlisted merge without trailers",headCommittedAt:"2026-12-15T08:42:30Z"}));
  const result=validateAgentEventSnapshot(snapshot,manifest());
  assert.ok(result.errors.some(error=>error.includes("PR #446 merge commit")&&error.includes("missing required")));
});
})();

test("canonical audit callers exactly match trusted templates and invoke read-only cores", () => {
  const root = path.resolve(__dirname, "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-audit-caller-manifest.json"), "utf8"));
  for (const [caller, template, core] of [
    [".github/workflows/agent-task-graph.yml", ".github/audit-caller-templates/agent-task-graph.yml", ".github/workflows/agent-task-graph-core.yml"],
    [".github/workflows/branch-lifecycle-audit.yml", ".github/audit-caller-templates/branch-lifecycle-audit.yml", ".github/workflows/branch-lifecycle-core.yml"]
  ]) {
    const actual = fs.readFileSync(path.join(root, caller), "utf8");
    const trustedTemplate = fs.readFileSync(path.join(root, template), "utf8");
    const coreWorkflow = fs.readFileSync(path.join(root, core), "utf8");
    const entry = manifest.callers[caller];
    assert.equal(actual, trustedTemplate);
    assert.equal(entry.template, template);
    assert.equal(entry.sha256, crypto.createHash("sha256").update(trustedTemplate).digest("hex"));
    assert.ok(actual.includes("@main"));
    for (const permission of ["contents: read", "issues: read", "pull-requests: read", "actions: read"]) assert.ok(actual.includes(permission));
    assert.equal(actual.includes("workflow_run:"), false);
    assert.equal(actual.includes("pull_request_target:"), false);
    assert.equal(actual.includes("steps:"), false);
    assert.ok(coreWorkflow.includes("  workflow_call:"));
    assert.ok(coreWorkflow.includes("Verify trusted caller workflow definition"));
    assert.equal(coreWorkflow.includes("contents: write"), false);
    assert.ok(coreWorkflow.includes("subjectSha: context.payload.pull_request?.head?.sha || context.payload.workflow_run?.head_sha || context.sha"));
    assert.ok(coreWorkflow.includes("context.payload.workflow_run?.id"));
    assert.ok(coreWorkflow.includes("context.payload.workflow_run?.head_sha"));
  }
});

test("canonical caller concurrency isolates PRs and coalesces repository events", () => {
  const root = path.resolve(__dirname, "..");
  const taskGraph = fs.readFileSync(path.join(root, ".github/workflows/agent-task-graph.yml"), "utf8");
  const branchLifecycle = fs.readFileSync(path.join(root, ".github/workflows/branch-lifecycle-audit.yml"), "utf8");
  assert.ok(taskGraph.includes("group: agent-task-graph-${{ github.repository }}-${{ github.event_name == 'pull_request' && github.event.pull_request.number || 'repo' }}"));
  assert.ok(branchLifecycle.includes("group: branch-lifecycle-${{ github.repository }}-${{ github.event_name == 'pull_request' && github.event.pull_request.number || 'repo' }}"));
  assert.ok(taskGraph.includes("cancel-in-progress: false"));
  assert.ok(branchLifecycle.includes("cancel-in-progress: false"));
});

const trustedRoot = path.join(__dirname, "..");
const readTrusted = relative => fs.readFileSync(path.join(trustedRoot, relative), "utf8");
const trustedDigest = value => crypto.createHash("sha256").update(value).digest("hex");

test("named workflow-run wrappers preserve exact PR head audits without cancelling in-flight runs", () => {
  const root = path.resolve(__dirname, "..");
  const wrappers = [
    [".github/workflows/agent-task-graph-workflow-run.yml", "agent-task-graph-core.yml"],
    [".github/workflows/branch-lifecycle-workflow-run.yml", "branch-lifecycle-core.yml"]
  ];
  for (const [relative, coreName] of wrappers) {
    const wrapper = fs.readFileSync(path.join(root, relative), "utf8");
    assert.ok(wrapper.includes('workflows: ["Regression tests", "Deterministic UI quality"]'));
    assert.equal(wrapper.includes('workflows: ["*"]'), false);
    assert.ok(wrapper.includes("if: github.event.workflow_run.event == 'pull_request'"));
    assert.ok(wrapper.includes("github.event.workflow_run.pull_requests[0].number || 'unassociated'"));
    assert.ok(wrapper.includes("cancel-in-progress: false"));
    assert.ok(wrapper.includes("uses: Afthen/wallet-money-tracker/.github/workflows/" + coreName + "@main"));
    assert.equal(wrapper.includes("pull_request_target:"), false);
  }
  for (const relative of [".github/workflows/agent-task-graph-core.yml", ".github/workflows/branch-lifecycle-core.yml"]) {
    const core = fs.readFileSync(path.join(root, relative), "utf8");
    assert.equal(core.includes("workflow_run:"), false, relative + " must remain workflow_call-only.");
    assert.ok(core.includes("context.payload.workflow_run?.head_sha"));
    assert.ok(core.includes("context.payload.workflow_run?.id"));
  }
});

test('trusted reusable audit cores are workflow_call-only and use read-only permissions', () => {
  const cases = [
    {
      caller: '.github/workflows/agent-task-graph.yml',
      template: '.github/audit-caller-templates/agent-task-graph.yml',
      core: '.github/workflows/agent-task-graph-core.yml',
      expectedUses: 'uses: Afthen/wallet-money-tracker/.github/workflows/agent-task-graph-core.yml@main'
    },
    {
      caller: '.github/workflows/branch-lifecycle-audit.yml',
      template: '.github/audit-caller-templates/branch-lifecycle-audit.yml',
      core: '.github/workflows/branch-lifecycle-core.yml',
      expectedUses: 'uses: Afthen/wallet-money-tracker/.github/workflows/branch-lifecycle-core.yml@main'
    }
  ];
  const manifest = JSON.parse(readTrusted('agent-audit-caller-manifest.json'));
  assert.equal(manifest.schemaVersion, 1);

  for (const item of cases) {
    const template = readTrusted(item.template);
    const core = readTrusted(item.core);
    const entry = manifest.callers[item.caller];

    assert.ok(entry, item.caller + ' must have a manifest entry');
    assert.equal(entry.template, item.template);
    assert.equal(entry.sha256, trustedDigest(template));
    assert.ok(template.includes(item.expectedUses));
    assert.ok(template.includes('caller_event_name: ${{ github.event_name }}'));
    assert.ok(template.includes('pull_request:\n    branches: [main]'));
    assert.equal(template.includes('steps:'), false);
    assert.equal(template.includes('workflow_run:'), false);
    assert.ok(template.includes("github.event_name == 'pull_request' && github.event.pull_request.number || 'repo'"), "direct PR callers must not share the legacy workflow-run concurrency key");
    assert.equal(template.includes('pull_request_target:'), false);
    const callerContent = readTrusted(item.caller);
    assert.equal(callerContent, template, item.caller + ' must exactly match the trusted template.');
    assert.ok(template.includes('contents: read'));
    assert.ok(template.includes('issues: read'));
    assert.ok(template.includes('pull-requests: read'));
    assert.ok(template.includes('actions: read'));
    assert.equal(template.includes('contents: write'), false);

    assert.ok(core.includes('on:\n  workflow_call:\n    inputs:\n      caller_event_name:'));
    assert.equal(core.includes('pull_request_target:'), false);
    assert.equal(core.includes('workflow_run:'), false);
    assert.ok(core.includes('Verify trusted caller workflow definition'));
    assert.ok(core.includes("if: inputs.caller_event_name == 'pull_request'"));
    assert.equal(core.includes("if: inputs.caller_event_name == 'pull_request' || inputs.caller_event_name == 'workflow_run'"), false);
    assert.ok(core.includes("process.env.CALLER_EVENT_NAME !== context.eventName"));
    assert.ok(core.includes("const { isHexSha } = require('./scripts/structured-text.js')"));
    assert.ok(core.includes("isHexSha(subjectSha || '')"));
    assert.ok(core.includes("isHexSha(sourceRun.head_sha || '')"));
    assert.equal(core.includes("/^[0-9a-f]{40}$/"), false);
    assert.ok(core.includes("sourceRun?.event !== 'pull_request'"));
    assert.ok(core.includes("sourceRun.pull_requests?.[0]?.number"));
    assert.ok(core.includes('github.rest.repos.getContent'));
    assert.ok(core.includes("crypto.createHash('sha256')"));
    assert.ok(core.includes('PR caller workflow differs from the trusted reusable-workflow template.'));
    assert.ok(core.includes('sourceSha: validatorSha'));
    assert.ok(core.includes('subjectSha: context.payload.pull_request?.head?.sha || context.payload.workflow_run?.head_sha || context.sha'));
    assert.ok(core.includes('context.payload.workflow_run?.id'));
    assert.ok(core.includes('context.payload.workflow_run?.head_sha'));
    assert.ok(core.includes("process.env.CALLER_EVENT_NAME + ':' + String(eventObjectId)"));
    assert.ok(core.includes('github.ref_name == github.event.repository.default_branch && github.sha || github.event.repository.default_branch'));
    assert.ok(core.includes('contents: read'));
    assert.equal(core.includes('contents: write'), false);
  }
});

test('canonical branch lifecycle caller is restricted to main pushes and bounded reconciliation', () => {
  const template = readTrusted('.github/audit-caller-templates/branch-lifecycle-audit.yml');
  assert.ok(template.includes('push:\n    branches: [main]'));
  assert.ok(template.includes("cron: '17 */6 * * *'"));
  assert.equal(template.includes("branches: ['**']"), false);
});

test('canonical callers invoke only trusted reusable workflow cores', () => {
  for (const pathName of [
    '.github/audit-caller-templates/agent-task-graph.yml',
    '.github/audit-caller-templates/branch-lifecycle-audit.yml'
  ]) {
    const content = readTrusted(pathName);
    assert.ok(content.includes('jobs:\n  audit:\n    uses: Afthen/wallet-money-tracker/.github/workflows/'));
    assert.equal(content.includes('run:'), false);
    assert.equal(content.includes('steps:'), false);
  }
});


test("post-CI audit gate allows only latest successful CI runs for the current PR head", () => {
  const { selectPostCiAudit } = require("../scripts/audit-workflow-coalescing");
  const head = "a".repeat(40);
  const pr = { number: 466, state: "open", head: { sha: head } };
  const runs = [
    { id: 10, name: "Regression tests", event: "pull_request", head_sha: head, run_number: 10, run_attempt: 1, status: "completed", conclusion: "success", updated_at: "2026-12-15T13:00:00Z" },
    { id: 20, name: "Deterministic UI quality", event: "pull_request", head_sha: head, run_number: 20, run_attempt: 1, status: "completed", conclusion: "success", updated_at: "2026-12-15T13:01:00Z" }
  ];
  const regression = { ...runs[0], pull_requests: [{ number: 466 }] };
  const ui = { ...runs[1], pull_requests: [{ number: 466 }] };
  assert.equal(selectPostCiAudit({ sourceRun: regression, pullRequest: pr, workflowRuns: runs }).shouldRun, true);
  assert.equal(selectPostCiAudit({ sourceRun: ui, pullRequest: pr, workflowRuns: runs }).shouldRun, true);
  assert.equal(selectPostCiAudit({ sourceRun: ui, pullRequest: pr, workflowRuns: runs, alreadyCompleted: true }).reason, "audit-already-completed-for-this-pr-head");
});

test("post-CI audit gate accepts full SHA-256 repository object identifiers", () => {
  const { selectPostCiAudit } = require("../scripts/audit-workflow-coalescing");
  const head = "a".repeat(64);
  const pr = { number: 466, state: "open", head: { sha: head } };
  const runs = [
    { id: 10, name: "Regression tests", event: "pull_request", head_sha: head, run_number: 10, run_attempt: 1, status: "completed", conclusion: "success" },
    { id: 20, name: "Deterministic UI quality", event: "pull_request", head_sha: head, run_number: 20, run_attempt: 1, status: "completed", conclusion: "success" }
  ];
  const source = { ...runs[1], pull_requests: [{ number: 466 }] };
  assert.deepEqual(selectPostCiAudit({ sourceRun: source, pullRequest: pr, workflowRuns: runs }), {
    shouldRun: true,
    reason: "latest-open-pr-head-has-both-successful-ci-runs"
  });
});

test("post-CI audit gate rejects stale heads, closed PRs, and unsuccessful latest checks", () => {
  const { selectPostCiAudit } = require("../scripts/audit-workflow-coalescing");
  const head = "a".repeat(40), stale = "b".repeat(40);
  const source = { id: 20, name: "Deterministic UI quality", event: "pull_request", head_sha: head, run_attempt: 1, pull_requests: [{ number: 466 }] };
  const pr = { number: 466, state: "open", head: { sha: head } };
  const runs = [
    { id: 10, name: "Regression tests", event: "pull_request", head_sha: head, run_number: 10, run_attempt: 1, status: "completed", conclusion: "success", updated_at: "2026-12-15T13:00:00Z" },
    { id: 20, name: "Deterministic UI quality", event: "pull_request", head_sha: head, run_number: 20, run_attempt: 1, status: "completed", conclusion: "success", updated_at: "2026-12-15T13:01:00Z" }
  ];
  assert.equal(selectPostCiAudit({ sourceRun: source, pullRequest: { ...pr, head: { sha: stale } }, workflowRuns: runs }).reason, "source-head-is-stale");
  assert.equal(selectPostCiAudit({ sourceRun: source, pullRequest: { ...pr, state: "closed" }, workflowRuns: runs }).reason, "pull-request-is-not-open-or-does-not-match");
  const failedLatest = [...runs, { ...runs[0], id: 11, run_number: 11, conclusion: "failure", updated_at: "2026-12-15T13:02:00Z" }];
  assert.equal(selectPostCiAudit({ sourceRun: source, pullRequest: pr, workflowRuns: failedLatest }).reason, "latest-required-ci-run-did-not-succeed");
});

test("post-CI audit gate requires the latest run attempt for the selected workflow", () => {
  const { selectPostCiAudit } = require("../scripts/audit-workflow-coalescing");
  const head = "a".repeat(40);
  const runs = [
    { id: 10, name: "Regression tests", event: "pull_request", head_sha: head, run_number: 10, run_attempt: 1, status: "completed", conclusion: "success", updated_at: "2026-12-15T13:00:00Z" },
    { id: 20, name: "Deterministic UI quality", event: "pull_request", head_sha: head, run_number: 20, run_attempt: 2, status: "completed", conclusion: "success", updated_at: "2026-12-15T13:01:00Z" }
  ];
  const source = { id: 20, name: "Deterministic UI quality", event: "pull_request", head_sha: head, run_attempt: 1, pull_requests: [{ number: 466 }] };
  const decision = selectPostCiAudit({
    sourceRun: source, pullRequest: { number: 466, state: "open", head: { sha: head } }, workflowRuns: runs
  });
  assert.equal(decision.shouldRun, false);
});

test("trusted reusable cores enforce only the current canonical caller template digest", () => {
  const root = path.resolve(__dirname, "..");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-audit-caller-manifest.json"), "utf8"));
  for (const [workflow, core] of [
    [".github/workflows/agent-task-graph.yml", ".github/workflows/agent-task-graph-core.yml"],
    [".github/workflows/branch-lifecycle-audit.yml", ".github/workflows/branch-lifecycle-core.yml"]
  ]) {
    const entry = manifest.callers[workflow];
    assert.equal(Object.hasOwn(entry, "nextSha256"), false);
    const source = fs.readFileSync(path.join(root, core), "utf8");
    assert.ok(source.includes("if (expected !== entry.sha256)"));
    assert.ok(source.includes("if (actual !== entry.sha256)"));
    assert.equal(source.includes("nextSha256"), false);
  }
});

test("canonical audit callers retain exact-head trusted PR checks and non-cancelling repository reconciliation", () => {
  const root = path.resolve(__dirname, "..");
  const graph = fs.readFileSync(path.join(root, ".github/workflows/agent-task-graph.yml"), "utf8");
  const branch = fs.readFileSync(path.join(root, ".github/workflows/branch-lifecycle-audit.yml"), "utf8");
  const graphTemplate = fs.readFileSync(path.join(root, ".github/audit-caller-templates/agent-task-graph.yml"), "utf8");
  const branchTemplate = fs.readFileSync(path.join(root, ".github/audit-caller-templates/branch-lifecycle-audit.yml"), "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-audit-caller-manifest.json"), "utf8"));
  for (const [callerPath, caller, template] of [
    [".github/workflows/agent-task-graph.yml", graph, graphTemplate],
    [".github/workflows/branch-lifecycle-audit.yml", branch, branchTemplate]
  ]) {
    assert.equal(caller, template);
    assert.ok(caller.includes("pull_request:\n    branches: [main]"));
    assert.ok(caller.includes("push:"));
    assert.ok(caller.includes("branches: [main]"));
    assert.ok(caller.includes("cancel-in-progress: false"));
    assert.equal(crypto.createHash("sha256").update(template).digest("hex"), manifest.callers[callerPath].sha256);
    assert.equal(Object.hasOwn(manifest.callers[callerPath], "nextSha256"), false);
  }
});

test("post-CI wrappers restore and save immutable per-PR-head success markers before repeating audit work", () => {
  const root = path.resolve(__dirname, "..");
  for (const [file, key] of [
    [".github/workflows/agent-task-graph-workflow-run.yml", "post-ci-task-graph-v1-"],
    [".github/workflows/branch-lifecycle-workflow-run.yml", "post-ci-branch-lifecycle-v1-"]
  ]) {
    const workflow = fs.readFileSync(path.join(root, file), "utf8");
    assert.ok(workflow.includes("actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9"));
    assert.ok(workflow.includes("actions/cache/save@55cc8345863c7cc4c66a329aec7e433d2d1c52a9"));
    assert.ok(workflow.includes(key));
    assert.ok(workflow.includes("ref: ${{ github.sha }}"));
    assert.equal(workflow.includes("ref: ${{ github.event.repository.default_branch }}"), false);
    assert.ok(workflow.includes("${{ github.sha }}"));
    assert.ok(workflow.includes("pulls.get"));
    assert.ok(workflow.includes("listWorkflowRunsForRepo"));
    assert.ok(workflow.includes("needs.preflight.outputs.should_run == 'true'"));
    assert.ok(workflow.includes("needs.audit.result == 'success'"));
  }
});

test("permits overlapping write sets only for an exact explicit PR stack",()=>{
  const parentHead="b".repeat(40), childHead="c".repeat(40), mainHead="a".repeat(40);
  const parent=candidate(1901,2901,"feature/lease-foundation",parentHead,{
    status:"blocked",eligible:false,blockers:["dependent implementation is stacked above this PR"]
  });
  const child=candidate(1902,2902,"feature/lease-writer",childHead,{
    status:"blocked",eligible:false,blockers:["parent PR must merge first"],
    stackedOn:2901,baseSha:parentHead
  });
  const parentMeta=metadataFromIssue(parent), childMeta=metadataFromIssue(child);
  childMeta.dependencies=[1901];
  childMeta.writeSet=["scripts/shared-lease.js"];
  parentMeta.writeSet=["scripts/shared-lease.js"];
  replaceMetadata(parent,parentMeta); replaceMetadata(child,childMeta);
  const parentPr=pull(2901,"feature/lease-foundation",parentHead,{baseSha:mainHead,changedPaths:["scripts/shared-lease.js"],closingIssueNumbers:[1901]});
  const childPr=pull(2902,"feature/lease-writer",childHead,{
    baseRef:"feature/lease-foundation",baseSha:parentHead,changedPaths:["scripts/shared-lease.js"],closingIssueNumbers:[1902]
  });
  assert.deepEqual(validateTaskGraph([parent,child],integrationContext([parentPr,childPr],mainHead)),[]);
  const invalid=JSON.parse(JSON.stringify(child));
  const invalidMeta=metadataFromIssue(invalid);
  invalidMeta.dependencies=[];
  replaceMetadata(invalid,invalidMeta);
  const errors=validateTaskGraph([parent,invalid],integrationContext([parentPr,childPr],mainHead));
  assert.ok(errors.some(error=>error.includes("write-set collision")));
  assert.ok(errors.some(error=>error.includes("not an explicit task dependency")));
});

test("rejects stacked PRs whose base ref or base SHA no longer matches the parent head",()=>{
  const parentHead="b".repeat(40), childHead="c".repeat(40), mainHead="a".repeat(40);
  const parent=candidate(1911,2911,"feature/parent",parentHead,{
    status:"blocked",eligible:false,blockers:["parent checks pending"]
  });
  const child=candidate(1912,2912,"feature/child",childHead,{
    status:"blocked",eligible:false,blockers:["stack parent pending"],stackedOn:2911,baseSha:parentHead
  });
  const childMeta=metadataFromIssue(child); childMeta.dependencies=[1911]; replaceMetadata(child,childMeta);
  const parentPr=pull(2911,"feature/parent",parentHead,{baseSha:mainHead});
  const staleChildPr=pull(2912,"feature/child",childHead,{baseRef:"feature/parent",baseSha:"d".repeat(40)});
  const errors=validateTaskGraph([parent,child],integrationContext([parentPr,staleChildPr],mainHead));
  assert.ok(errors.some(error=>error.includes("pull request base SHA changed") || error.includes("stacked PR base ref/SHA does not exactly match")));
});


(() => {
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseTypedEventEnvelope, selectTypedEventMetadata, hasTypedEventMarker } = require("../scripts/agent-event-metadata.v2");
const timestamp = "2026-12-17T12:00:00Z";
function event(sourceType, number, eventId) { return { eventId, executionId: "exec-547-shared",
  runId: null, sourceId: sourceType + ":" + number, sourceType, taskId: "issue-547" }; }
function legacyEvent(sourceType, number, eventId) { return { ...event(sourceType, number, eventId),
  occurredAt: timestamp, recordedAt: "2026-12-17T12:01:00Z" }; }
function body(events) { return "<!-- agent-event:v2 -->\n```json\n" + JSON.stringify({ schemaVersion: 2, events }, null, 2) + "\n```\n<!-- /agent-event:v2 -->"; }
test("parses linked issue and pull-request events with exact typed fields", () => {
  const value = body([event("issue", 547, "evt-issue"), event("pull_request", 567, "evt-pr")]);
  const parsed = parseTypedEventEnvelope(value);
  assert.equal(hasTypedEventMarker(value), true); assert.equal(parsed.schemaVersion, 2);
  assert.equal(selectTypedEventMetadata(parsed, "issue", 547).eventId, "evt-issue");
  assert.equal(selectTypedEventMetadata(parsed, "pull_request", 567).eventId, "evt-pr");
});
test("rejects missing, duplicated, reversed, and malformed typed markers", () => {
  const valid = body([event("issue", 547, "evt-i"), event("pull_request", 567, "evt-p")]);
  assert.throws(() => parseTypedEventEnvelope("ordinary text"), /markers/);
  assert.throws(() => parseTypedEventEnvelope(valid + valid), /markers|fenced JSON/);
  assert.throws(() => parseTypedEventEnvelope("<!-- /agent-event:v2 -->\n" + valid), /markers/);
  assert.throws(() => parseTypedEventEnvelope("<!-- agent-event:v2 -->\nnot json\n<!-- /agent-event:v2 -->"), /fenced JSON/);
});
test("rejects duplicate event IDs and duplicate source identities", () => {
  assert.throws(() => parseTypedEventEnvelope(body([event("issue", 547, "evt-x"), event("pull_request", 567, "evt-x")])), /eventId values must be unique/);
  assert.throws(() => parseTypedEventEnvelope(body([event("issue", 547, "evt-i"), event("issue", 547, "evt-p")])), /source identities must be unique/);
});
test("rejects source type mismatches and unsafe source numbers", () => {
  const wrong = event("issue", 547, "evt-i"); wrong.sourceId = "pull_request:547";
  assert.throws(() => parseTypedEventEnvelope(body([wrong, event("pull_request", 567, "evt-p")])), /sourceId must match/);
  const unsafe = event("pull_request", 567, "evt-p"); unsafe.sourceId = "pull_request:9007199254740992";
  assert.throws(() => parseTypedEventEnvelope(body([event("issue", 547, "evt-i"), unsafe])), /safe positive source number/);
});
test("rejects inconsistent task identity", () => {
  const different = event("pull_request", 567, "evt-p"); different.taskId = "issue-999";
  assert.throws(() => parseTypedEventEnvelope(body([event("issue", 547, "evt-i"), different])), /share taskId/);
});
test("retains strict parsing for historical timestamp-bearing typed events", () => {
  const parsed = parseTypedEventEnvelope(body([legacyEvent("issue", 547, "evt-i"), legacyEvent("pull_request", 567, "evt-p")]));
  assert.equal(parsed.events[0].occurredAt, timestamp);
  const early = legacyEvent("pull_request", 567, "evt-p"); early.recordedAt = "2026-12-17T11:00:00Z";
  assert.throws(() => parseTypedEventEnvelope(body([legacyEvent("issue", 547, "evt-i"), early])), /must not precede/);
  const partial = event("issue", 547, "evt-i"); partial.occurredAt = timestamp;
  assert.throws(() => parseTypedEventEnvelope(body([partial, event("pull_request", 567, "evt-p")])), /exactly the required source and event fields/);
});
test("requires exactly one event for the selected source identity", () => {
  const parsed = parseTypedEventEnvelope(body([event("issue", 547, "evt-i"), event("pull_request", 567, "evt-p")]));
  assert.throws(() => selectTypedEventMetadata(parsed, "issue", 548), /exactly one event/);
  assert.throws(() => selectTypedEventMetadata(parsed, "commit", 1), /source is invalid/);
});
test("closed tasks are archived and do not require reciprocal active-graph links",()=>{const parent=wrapped(metadata(1101,null,[1102]));parent.state="open";const archivedChild={number:1102,state:"closed",body:"retired without task metadata"};assert.deepEqual(validateTaskGraph([parent,archivedChild]),[]);const activeChild=wrapped(metadata(1103,1102,[]));activeChild.state="open";assert.ok(validateTaskGraph([archivedChild,activeChild]).some(error=>error.includes("active task cannot remain under closed parent #1102")));});

test("archived-link tolerance never hides missing active task nodes",()=>{const parent=wrapped(metadata(1111,null,[1112]));parent.state="open";const openChild={number:1112,state:"open",body:"active but not task-bearing"};assert.ok(validateTaskGraph([parent,openChild]).some(error=>error.includes("child #1112 is not in the active task graph")));const activeChild=wrapped(metadata(1113,1112,[]));activeChild.state="open";const openParent={number:1112,state:"open",body:"active but not task-bearing"};assert.ok(validateTaskGraph([openParent,activeChild]).some(error=>error.includes("parent #1112 is not in the active task graph")));});
})();



test("post-M-11 remediation manifest and validator allowlist bind exact recent PR merge SHAs", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../docs/agent-event-remediations.json"), "utf8"));
  const validator = fs.readFileSync(path.join(__dirname, "../scripts/agent-event-audit.js"), "utf8");
  const expected = [
    [782, "21b5a7a5e223a43d92608eefdcdd1100ee00d8ed789589c3a420a6109c880437", "issue-781"],
    [784, "38b4f685bc8e4ce332db760fc36834b17e1ad098c531abaad71edecf1ffcbb0c", "issue-783"],
    [788, "47804834cf4897342eb7f495e57e2b6d3ccb710f89c2e1831ed6a4961011cafe", "issue-787"],
    [791, "776139a987e8e424ace9447ac5c4e3f05a65950950504db4130bcccd31f3e409", "issue-790"],
    [793, "f066c8f0868909c741a93e25bb89a96ddd7bb42b998d5820b523bc37d65aa80f", "issue-792"],
    [796, "52cd1616939ad13c64a8f34e0f3b4aa0a83152254d7b561b06922dbcd2852900", "issue-794"]
  ];
  for (const [pullRequest, mergeCommitSha, taskId] of expected) {
    const record = manifest.postMigrationRemediations.find(item => item.pullRequest === pullRequest);
    assert.ok(record, "missing exact remediation for PR #" + pullRequest);
    assert.equal(record.mergeCommitSha, mergeCommitSha);
    assert.equal(record.source, "pull-request-event-record");
    assert.equal(record.eventMetadata.schemaVersion, 3);
    assert.equal(record.eventMetadata.taskId, taskId);
    assert.equal(record.eventMetadata.runId, null);
    assert.ok(validator.includes("[" + pullRequest + ", \"" + mergeCommitSha + "\"]"), "validator must allowlist the exact merge SHA");
    assert.notEqual(record.mergeCommitSha, "0".repeat(64));
  }
});
