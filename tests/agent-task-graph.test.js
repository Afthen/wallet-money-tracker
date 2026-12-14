const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {metadataFromIssue,validateTaskGraph,pathsOverlap,buildTaskQueue}=require("../scripts/validate-agent-task-graph");
const mergePolicy={
  schemaVersion:1,
  targetBranch:"main",
  maxConcurrentHeldGates:1,
  statuses:["blocked","queued","eligible","held","merged"],
  mergeGateStates:["free","held","released"],
  requiredChecks:["Regression tests","Agent task graph audit","Branch lifecycle audit"]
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
test("accepts reciprocal hierarchy with disjoint active write sets",()=>assert.deepEqual(validateTaskGraph(fixture("valid-disjoint.json")),[]));
test("rejects exact and ancestor/descendant write-set collisions",()=>{const e=validateTaskGraph(fixture("overlap.json"));assert.ok(e.some(x=>x.includes("write-set collision")&&x.includes("#101")&&x.includes("#102")));assert.equal(pathsOverlap("src/module/","src/module/file.ts"),true);assert.equal(pathsOverlap("src/a.ts","src/b.ts"),false);});
test("rejects missing reciprocal links",()=>{const e=validateTaskGraph([wrapped(metadata(201,200,[])),wrapped(metadata(200,null,[]))]);assert.ok(e.some(x=>x.includes("does not list this child")));});
test("rejects hierarchy cycles",()=>{const e=validateTaskGraph([wrapped(metadata(301,302,[302])),wrapped(metadata(302,301,[301]))]);assert.ok(e.some(x=>x.includes("hierarchy cycle")));});
test("rejects unsafe paths and incomplete checkpoints",()=>{const m=metadata(401,null,[],["../outside","/absolute"]);m.checkpoint.nextAction="";const e=validateTaskGraph([wrapped(m)]);assert.ok(e.some(x=>x.includes("unsafe writeSet path")));assert.ok(e.some(x=>x.includes("checkpoint requires")));});
test("rejects shared-resource collisions",()=>{const e=validateTaskGraph([wrapped(metadata(501,null,[],["src/a.ts"],["package-lock"])),wrapped(metadata(502,null,[],["src/b.ts"],["package-lock"]))]);assert.ok(e.some(x=>x.includes("shared-resource collision")));});
test("does not reserve queued work against ready work",()=>{const q=metadata(601,null,[],["src/shared.ts"]);q.readiness="queued";assert.deepEqual(validateTaskGraph([wrapped(q),wrapped(metadata(602,null,[],["src/shared.ts"]))]),[]);});
test("rejects issue number mismatch",()=>{const w=wrapped(metadata(701,null,[]));w.number=702;assert.ok(validateTaskGraph([w]).some(x=>x.includes("must match GitHub issue number")));});

test("rejects incomplete task metadata markers",()=>{const issue={number:801,body:"<!-- agent-task:v1 -->"};assert.ok(validateTaskGraph([issue]).some(e=>e.includes("markers are incomplete or duplicated")));});
test("rejects duplicate issue numbers in the captured snapshot",()=>{const item=wrapped(metadata(802,null,[]));assert.ok(validateTaskGraph([item,item]).some(e=>e.includes("duplicate issue number")));});
test("surfaces disjoint ready candidates in the machine-readable queue",()=>{const queue=buildTaskQueue(fixture("valid-disjoint.json"));assert.deepEqual(queue.readyCandidates.map(item=>item.issue),[101,102]);assert.deepEqual(queue.deferredCandidates,[]);});
test("withholds all ready candidates when the graph has a collision",()=>{const queue=buildTaskQueue(fixture("overlap.json"));assert.deepEqual(queue.readyCandidates,[]);assert.ok(queue.deferredCandidates.every(item=>item.reasons.some(reason=>reason.includes("validation failed"))));});
test("defers ready work until its dependency issue is closed",()=>{const dependent=metadata(901,null,[]);dependent.dependencies=[900];const issue=wrapped(dependent);issue.state="open";const dependency={number:900,state:"open",body:""};const queue=buildTaskQueue([dependency,issue]);assert.deepEqual(queue.readyCandidates,[]);assert.ok(queue.deferredCandidates[0].reasons.some(reason=>reason.includes("dependency #900 is open")));});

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
