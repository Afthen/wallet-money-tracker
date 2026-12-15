const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const { extractTopLevelMarkedBlock, extractMarkedContent, extractFencedCode, scanIssueReferences, parseKnownTrailers, isHexSha, isSha256Digest, isValidIdentifier, isTaskProfileId, isDecimalInteger } = require("../scripts/structured-text");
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

// M-11 event audit and snapshot tests stay in the repository's already-registered test suite.
(() => {
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateAgentEventSnapshot,
  parseCommitTrailers
} = require("../scripts/agent-event-audit");
const { captureCommentReviewRecords } = require("../scripts/github-task-snapshot");
const { renderEventMetadata } = require("../scripts/agent-event-metadata");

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
  return renderEventMetadata(metadata);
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

test("validates assistant-authored issue comments, PR comments, submitted reviews, and inline review comments", () => {
  const snapshot = baseSnapshot();
  const body = (eventId) => "<!-- authored-by:assistant -->\n" + eventBlock({ eventId });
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
  snapshot.comments = [{
    id: 908, kind: "issue_comment", parentNumber: 381,
    body: "<!-- authored-by:assistant -->\n<!-- agent-event:v1 -->\n\x60\x60\x60json\n" +
      JSON.stringify({ schemaVersion: 1, agentId: "legacy-agent" }) +
      "\n\x60\x60\x60\n<!-- /agent-event:v1 -->",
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
    body: "<!-- authored-by:assistant -->\n" + eventBlock({ eventId: "evt-review-time", occurredAt: "2026-12-14T14:31:00Z" }),
    createdAt: "2026-12-14T14:30:00Z", submittedAt: "2026-12-14T14:30:00Z", authorLogin: "owner"
  }];
  const result = validateAgentEventSnapshot(snapshot);
  assert.ok(result.errors.some(error => error.includes("submittedAt timestamp")));
});

test("captures paginated conversation comments and reviews through GraphQL and inline comments through bounded REST pages", async () => {
  const graphCalls = [];
  const restCalls = [];
  const comments = (kind, page) => Array.from({ length: page === 1 ? 100 : 1 }, (_, index) => ({
    databaseId: (page - 1) * 100 + index + 1,
    body: kind + " body",
    createdAt: "2026-12-14T14:30:00Z",
    author: { login: "owner" }
  }));
  const reviews = page => Array.from({ length: page === 1 ? 100 : 1 }, (_, index) => ({
    databaseId: (page - 1) * 100 + index + 1,
    body: "review body",
    submittedAt: "2026-12-14T14:30:00Z",
    state: "COMMENTED",
    author: { login: "owner" }
  }));
  const connection = (nodes, cursor) => ({
    nodes,
    pageInfo: { hasNextPage: true, endCursor: cursor }
  });
  const issues = [{ number: 1, comments: connection(comments("issue", 1), "issue-next") }];
  const pullRequests = [{
    number: 2,
    comments: connection(comments("pr", 1), "pr-next"),
    reviews: connection(reviews(1), "review-next")
  }];
  const graphql = async (query, variables) => {
    graphCalls.push({ query, variables });
    assert.match(query, /page0: issue\(number:1\)/);
    assert.match(query, /page1: pullRequest\(number:2\)/);
    assert.match(query, /page2: pullRequest\(number:2\)/);
    return { repository: {
      page0: { comments: { nodes: comments("issue", 2), pageInfo: { hasNextPage: false, endCursor: null } } },
      page1: { comments: { nodes: comments("pr", 2), pageInfo: { hasNextPage: false, endCursor: null } } },
      page2: { reviews: { nodes: reviews(2), pageInfo: { hasNextPage: false, endCursor: null } } }
    } };
  };
  const inlinePage = page => Array.from({ length: page === 1 ? 100 : 1 }, (_, index) => ({
    id: (page - 1) * 100 + index + 1,
    body: "inline body",
    created_at: "2026-12-14T14:30:00Z",
    user: { login: "owner" }
  }));
  const rest = { pulls: {
    listReviewComments: async args => {
      restCalls.push(args.page);
      return { data: inlinePage(args.page) };
    }
  } };
  const records = await captureCommentReviewRecords(graphql, rest, "owner", "repo", issues, pullRequests);
  assert.equal(records.length, 404);
  assert.equal(graphCalls.length, 1);
  assert.equal(graphCalls[0].variables.cursor0, "issue-next");
  assert.equal(graphCalls[0].variables.cursor1, "pr-next");
  assert.equal(graphCalls[0].variables.cursor2, "review-next");
  assert.deepEqual(restCalls, [1, 2]);
  const submitted = records.find(record => record.kind === "pull_request_review");
  assert.equal(submitted.id, 1);
  assert.equal(submitted.submittedAt, "2026-12-14T14:30:00Z");
  assert.equal(submitted.parentNumber, 2);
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

test("task-graph workflow checks out the immutable triggering SHA and fetches canonical main", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../.github/workflows/agent-task-graph.yml"), "utf8");
  assert.ok(workflow.includes("ref: ${{ github.sha }}"));
  assert.ok(workflow.includes("refs/heads/${DEFAULT_BRANCH}:refs/remotes/origin/${DEFAULT_BRANCH}"));
  assert.ok(workflow.includes("name: Fetch canonical main ref"));
  assert.doesNotMatch(workflow, /name: Fetch exact triggering source after canonical main/);
  assert.doesNotMatch(workflow, /name: Check out exact triggering commit/);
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
