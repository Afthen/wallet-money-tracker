const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {buildBranchLifecycleReport,compareLocalRefs}=require("../scripts/branch-lifecycle-report");
const os=require("node:os"),{execFileSync}=require("node:child_process");
const fixture=()=>JSON.parse(fs.readFileSync(path.join(__dirname,"fixtures/branch-lifecycle/representative.json"),"utf8"));
test("classifies exact merged PR heads as owner-side cleanup candidates",()=>{const r=buildBranchLifecycleReport(fixture());const b=r.branches.find(x=>x.name==="feature/merged");assert.equal(b.status,"merged-pr");assert.equal(b.safeForOwnerCleanup,true);assert.deepEqual(b.prNumbers,[1]);});
test("requires an explicit merged superseder for closed unmerged PR branches",()=>{const r=buildBranchLifecycleReport(fixture());const b=r.branches.find(x=>x.name==="feature/superseded");assert.equal(b.status,"superseded-closed-pr");assert.equal(b.safeForOwnerCleanup,true);assert.ok(b.reason.includes("#3"));});
test("requires value review for closed PR branches without a merged superseder",()=>{const s=fixture();s.pullRequests[1].supersededByPrNumbers=[999];const r=buildBranchLifecycleReport(s);const b=r.branches.find(x=>x.name==="feature/superseded");assert.equal(b.status,"closed-unmerged-no-superseder");assert.equal(b.safeForOwnerCleanup,false);});
test("classifies open PR branches as active",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/active");assert.equal(b.status,"active-pr");assert.equal(b.safeForOwnerCleanup,false);});
test("requires review of commits after the associated PR head",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/post-pr-commit");assert.equal(b.status,"branch-tip-after-pr-head");assert.equal(b.safeForOwnerCleanup,false);});
test("maps task-owned branches without PRs to their issue metadata",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/task-owned");assert.equal(b.status,"task-owned-no-pr");assert.deepEqual(b.issueNumbers,[7]);});
test("requires value review for untracked branches with unique commits",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/orphan");assert.equal(b.status,"untracked-with-unique-commits");assert.equal(b.aheadBy,3);assert.equal(b.safeForOwnerCleanup,false);});
test("surfaces branches already contained in main as cleanup candidates",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/ancestor");assert.equal(b.status,"fully-contained-in-main");assert.equal(b.safeForOwnerCleanup,true);});
test("redacts sensitive-looking changed paths while retaining a warning flag",()=>{const s=fixture();s.comparisons[2].sensitivePathWarning=true;const r=buildBranchLifecycleReport(s);const b=r.branches.find(x=>x.name==="feature/sensitive");assert.equal(b.sensitivePathWarning,true);assert.equal(JSON.stringify(r).includes("plaintext"),false);});
test("reports deterministic branch and cleanup totals",()=>{const r=buildBranchLifecycleReport(fixture());assert.equal(r.ok,true);assert.equal(r.summary.nonMainBranches,9);assert.equal(r.summary.cleanupCandidateCount,4);assert.deepEqual(r.cleanupCandidates.map(x=>x.name),["feature/ancestor","feature/merged","feature/replacement","feature/superseded"]);});
test("rejects duplicate branch refs and missing default branch",()=>{const s=fixture();s.branches.push({...s.branches[1]});s.branches=s.branches.filter(x=>x.name!=="main");const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false);assert.ok(r.errors.some(x=>x.includes("duplicate branch name")));assert.ok(r.errors.some(x=>x.includes("default branch is missing")));});

test("does not classify a failed main comparison as safe cleanup",()=>{const s=fixture();s.comparisons.push({branch:"feature/unavailable",status:"comparison-error",aheadBy:null,behindBy:null,changedPathCount:null,sensitivePathWarning:false});s.branches.push({name:"feature/unavailable",sha:"u1"});const b=buildBranchLifecycleReport(s).branches.find(x=>x.name==="feature/unavailable");assert.equal(b.status,"untracked-comparison-error");assert.equal(b.safeForOwnerCleanup,false);});
test("fails closed when task metadata parsing fails",()=>{const s=fixture();s.issues.push({number:8,state:"open",taskMetadataError:true});const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false);assert.deepEqual(r.cleanupCandidates,[]);assert.ok(r.errors.some(x=>x.includes("could not be parsed")));});
test("queued and blocked tasks using main as a base checkpoint do not claim the default branch",()=>{for(const readiness of ["queued","blocked"]){const s=fixture();s.issues.push({number:8,state:"open",taskMetadata:{...s.issues[0].taskMetadata,issue:8,readiness,checkpoint:{...s.issues[0].taskMetadata.checkpoint,branch:"main"}}});const r=buildBranchLifecycleReport(s);assert.equal(r.ok,true,readiness);assert.deepEqual(r.errors,[]);}});
test("active and ready tasks cannot claim the default branch instead of an isolated feature branch",()=>{for(const readiness of ["active","ready"]){const s=fixture();s.issues.push({number:8,state:"open",taskMetadata:{...s.issues[0].taskMetadata,issue:8,readiness,checkpoint:{...s.issues[0].taskMetadata.checkpoint,branch:"main"}}});const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false,readiness);assert.ok(r.errors.some(x=>x.includes("active or ready task cannot own the default branch")));}});
test("trusted branch lifecycle core propagates reporter failure through tee",()=>{const workflow=fs.readFileSync(path.join(__dirname,"..",".github","workflows","branch-lifecycle-core.yml"),"utf8");assert.ok(workflow.includes("run: set -o pipefail; node scripts/branch-lifecycle-report.js /tmp/branch-lifecycle-snapshot.json | tee /tmp/branch-lifecycle-report.json"));});
test("multiple queued plan-only tasks do not claim a shared branch",()=>{const s=fixture();for(const number of [8,9])s.issues.push({number,state:"open",taskMetadata:{...s.issues[0].taskMetadata,issue:number,readiness:"queued",writeSet:[],integration:undefined,checkpoint:{...s.issues[0].taskMetadata.checkpoint,branch:"plan-only"}}});const r=buildBranchLifecycleReport(s);assert.equal(r.ok,true);assert.deepEqual(r.errors,[]);});
test("plan-only is rejected when a task is active or has reserved writes/shared resources",()=>{const s=fixture();s.issues[0].taskMetadata.checkpoint.branch="plan-only";s.issues[0].taskMetadata.readiness="active";s.issues[0].taskMetadata.writeSet=["src/app.js"];const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false);assert.ok(r.errors.some(x=>x.includes("plan-only checkpoint is only valid")));const shared=fixture();shared.issues[0].taskMetadata.checkpoint.branch="plan-only";shared.issues[0].taskMetadata.readiness="queued";shared.issues[0].taskMetadata.writeSet=[];shared.issues[0].taskMetadata.sharedResources=["lease-registry"];const sharedResult=buildBranchLifecycleReport(shared);assert.equal(sharedResult.ok,false);assert.ok(sharedResult.errors.some(x=>x.includes("shared resources")));});
test("queued child tasks do not compete with active branch ownership",()=>{const s=fixture();s.issues.push({number:8,state:"open",taskMetadata:{...s.issues[0].taskMetadata,issue:8,readiness:"queued"}});const r=buildBranchLifecycleReport(s);assert.equal(r.ok,true);assert.deepEqual(r.errors,[]);assert.deepEqual(r.branches.find(x=>x.name==="feature/task-owned").issueNumbers,[7]);});
test("fails closed when multiple tasks claim the same branch",()=>{const s=fixture();s.issues.push({number:8,state:"open",taskMetadata:{...s.issues[0].taskMetadata,issue:8}});const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false);assert.deepEqual(r.cleanupCandidates,[]);assert.ok(r.errors.some(x=>x.includes("multiple task issues own branch")));});

test("filters PR-number and nonexistent references against real issue numbers",()=>{const s=fixture();s.validIssueNumbers=[7,100,102];s.pullRequests[3].linkedIssueNumbers=[4,999,102];const r=buildBranchLifecycleReport(s);const b=r.branches.find(x=>x.name==="feature/active");assert.deepEqual(b.issueNumbers,[102]);assert.equal(b.traceabilityGap,false);});
test("uses task checkpoint ownership as an issue link",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/task-owned");assert.deepEqual(b.issueNumbers,[7]);assert.equal(b.traceabilityGap,false);});
test("reports historical merged and superseded branches without issue links",()=>{const s=fixture();s.pullRequests[0].linkedIssueNumbers=[];s.pullRequests[1].linkedIssueNumbers=[];const r=buildBranchLifecycleReport(s);assert.equal(r.ok,true);assert.ok(r.traceabilityGaps.some(x=>x.name==="feature/merged"));assert.ok(r.traceabilityGaps.some(x=>x.name==="feature/superseded"));});

test("fails when an active PR has no real issue link",()=>{const s=fixture();s.pullRequests[3].linkedIssueNumbers=[999];const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false);assert.ok(r.errors.some(x=>x.includes("active PR branch feature/active")));assert.ok(r.traceabilityGaps.some(x=>x.name==="feature/active"));});
test("passes when an active PR references a real issue",()=>{const s=fixture();s.pullRequests[3].linkedIssueNumbers=[102];const r=buildBranchLifecycleReport(s);assert.equal(r.ok,true);assert.equal(r.branches.find(x=>x.name==="feature/active").traceabilityGap,false);});

test("closed task traceability does not imply branch preservation when the branch is contained in main",()=>{const s=fixture();s.issues[0].state="closed";s.comparisons.push({branch:"feature/task-owned",status:"behind",aheadBy:0,behindBy:8,changedPathCount:0,sensitivePathWarning:false});const r=buildBranchLifecycleReport(s);const b=r.branches.find(x=>x.name==="feature/task-owned");assert.equal(b.traceabilityGap,false);assert.deepEqual(b.issueNumbers,[7]);assert.equal(b.status,"historical-contained-in-main");assert.equal(b.safeForOwnerCleanup,true);assert.equal(b.reason.toLowerCase().includes("preserv"),false);});

test("historical branches with unique commits and sensitive paths require review, not preservation",()=>{const s=fixture();s.issues[0].state="closed";s.comparisons.push({branch:"feature/task-owned",status:"diverged",aheadBy:105,behindBy:228,changedPathCount:10,sensitivePathWarning:true});const b=buildBranchLifecycleReport(s).branches.find(x=>x.name==="feature/task-owned");assert.equal(b.status,"historical-unique-commits");assert.equal(b.safeForOwnerCleanup,false);assert.ok(b.reason.includes("sensitive-path warning"));assert.equal(b.reason.toLowerCase().includes("preserv"),false);assert.equal(buildBranchLifecycleReport(s).cleanupCandidates.some(item=>item.name==="feature/task-owned"),false);});
test("closed task metadata cannot satisfy active PR issue-link enforcement",()=>{const s=fixture();s.issues[0].state="closed";s.issues[0].taskMetadata.checkpoint.branch="feature/active";s.pullRequests[3].linkedIssueNumbers=[999];const r=buildBranchLifecycleReport(s);const b=r.branches.find(x=>x.name==="feature/active");assert.equal(b.traceabilityGap,false);assert.deepEqual(b.issueNumbers,[7]);assert.ok(r.errors.some(x=>x.includes("active PR branch feature/active")));});

test("sorts historical traceability gaps deterministically",()=>{const s=fixture();s.pullRequests[0].linkedIssueNumbers=[];s.pullRequests[2].linkedIssueNumbers=[];const r=buildBranchLifecycleReport(s);const names=r.traceabilityGaps.map(x=>x.name);assert.deepEqual(names,[...names].sort());assert.equal(r.summary.traceabilityGapCount,names.length);});

test("classifies post-PR commits as superseded only when a named superseder merged",()=>{const s=fixture();s.pullRequests.find(x=>x.number===5).supersededByPrNumbers=[3];const r=buildBranchLifecycleReport(s);const b=r.branches.find(x=>x.name==="feature/post-pr-commit");assert.equal(b.status,"superseded-post-pr-commit");assert.equal(b.safeForOwnerCleanup,true);assert.deepEqual(b.issueNumbers,[103]);});

test("local Git comparison preserves ahead/behind counts and sensitive-path warnings",()=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"branch-lifecycle-git-"));
 const git=(...args)=>execFileSync("git",args,{cwd,stdio:"ignore"});
 try {
  git("init","-b","main");
  git("config","user.email","ci@example.invalid");
  git("config","user.name","CI");
  fs.writeFileSync(path.join(cwd,"base.txt"),"base");
  git("add","base.txt");git("commit","-m","base");
  git("branch","feature");
  fs.writeFileSync(path.join(cwd,"main-only.txt"),"main");
  git("add","main-only.txt");git("commit","-m","main change");
  git("checkout","feature");
  fs.mkdirSync(path.join(cwd,"historical-export"),{recursive:true});
  fs.writeFileSync(path.join(cwd,"historical-export","plaintext.csv"),"synthetic");
  git("add",".");git("commit","-m","sensitive path change");
  const result=compareLocalRefs({baseRef:"main",headRef:"feature",cwd});
  assert.equal(result.status,"diverged");
  assert.equal(result.aheadBy,1);
  assert.equal(result.behindBy,1);
  assert.equal(result.changedPathCount,1);
  assert.equal(result.sensitivePathWarning,true);
 } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
});
test("local Git comparison fails closed when a branch ref is missing",()=>{
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"branch-lifecycle-missing-"));
 const git=(...args)=>execFileSync("git",args,{cwd,stdio:"ignore"});
 try {
  git("init","-b","main");git("config","user.email","ci@example.invalid");git("config","user.name","CI");
  fs.writeFileSync(path.join(cwd,"base.txt"),"base");git("add","base.txt");git("commit","-m","base");
  const result=compareLocalRefs({baseRef:"main",headRef:"missing",cwd});
  assert.equal(result.status,"comparison-error");
  assert.equal(result.aheadBy,null);
  assert.equal(result.sensitivePathWarning,false);
 } finally { fs.rmSync(cwd,{recursive:true,force:true}); }
});
test("trusted reusable cores use exact main checkouts and local Git comparisons",()=>{
 const root=path.join(__dirname,"..");
 const ui=fs.readFileSync(path.join(root,".github","workflows","ui-quality.yml"),"utf8");
 const regression=fs.readFileSync(path.join(root,".github","workflows","test.yml"),"utf8");
 const graphCaller=fs.readFileSync(path.join(root,".github","workflows","agent-task-graph.yml"),"utf8");
 const branchCaller=fs.readFileSync(path.join(root,".github","workflows","branch-lifecycle-audit.yml"),"utf8");
 const graph=fs.readFileSync(path.join(root,".github","workflows","agent-task-graph-core.yml"),"utf8");
 const branches=fs.readFileSync(path.join(root,".github","workflows","branch-lifecycle-core.yml"),"utf8");
 const deploy=fs.readFileSync(path.join(root,".github","workflows","deploy-pages.yml"),"utf8");
 for(const workflow of [ui,regression]) assert.ok(workflow.includes("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"));
 assert.ok(deploy.includes("actions/checkout@11d5960a326750d5838078e36cf38b85af677262"));
 assert.ok(ui.includes('git checkout --detach "$UI_QUALITY_SHA"'));
 assert.ok(deploy.includes('git checkout --detach "$GITHUB_SHA"'));
 for(const caller of [graphCaller,branchCaller]) {
  assert.ok(caller.includes("uses: Afthen/wallet-money-tracker/.github/workflows/"));
  assert.equal(caller.includes("actions/checkout@"),false);
  assert.equal(caller.includes("run:"),false);
  assert.equal(caller.includes("steps:"),false);
 }
 for(const core of [graph,branches]) {
  assert.ok(core.includes("ref: ${{ github.ref_name == github.event.repository.default_branch && github.sha || github.event.repository.default_branch }}"));
  assert.ok(core.includes("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"));
  assert.ok(core.includes("git config --global init.defaultObjectFormat sha256"));
  assert.equal(core.includes("pull_request_target:"),false);
  assert.equal(core.includes("contents: write"),false);
  assert.equal(core.includes("refs/pull/{0}/merge"),false);
 }
 assert.ok(branchCaller.includes("push:\n    branches: [main]"));
 assert.ok(branchCaller.includes("schedule:"));
 assert.ok(branchCaller.includes("create:"));
 assert.ok(branchCaller.includes("delete:"));
 assert.ok(branches.includes("for-each-ref"));
 assert.ok(graph.includes('"rev-list", "--parents", "-n", "1"'));
 for(const workflow of [ui,regression,deploy]) assert.equal(workflow.includes("repos.getContent"),false);
 for(const core of [graph,branches]) assert.ok(core.includes("github.rest.repos.getContent"));
 assert.equal(regression.includes("compareCommits"),false);
 assert.equal(branches.includes("compareCommitsWithBasehead"),false);
 assert.ok(regression.includes('["diff", "--name-only", "-z"'));
 assert.ok(branches.includes("compareLocalRefs"));
});

test("task-graph and branch-lifecycle cores use a shared bounded GraphQL snapshot",()=>{
 const root=path.join(__dirname,"..");
 const graph=fs.readFileSync(path.join(root,".github","workflows","agent-task-graph-core.yml"),"utf8");
 const branches=fs.readFileSync(path.join(root,".github","workflows","branch-lifecycle-core.yml"),"utf8");
 const snapshot=fs.readFileSync(path.join(root,"scripts","github-task-snapshot.js"),"utf8");
 for(const workflow of [graph,branches]) {
  assert.ok(workflow.includes("captureRepositorySnapshot"));
  assert.equal(workflow.includes("github.paginate"),false);
  assert.equal(workflow.includes("github.rest.pulls."),false);
 }
 assert.ok(branches.includes("for-each-ref"));
 assert.ok(snapshot.includes("pullRequests(first:100"));
 assert.ok(snapshot.includes("pageInfo { hasNextPage endCursor }"));
 assert.ok(snapshot.includes("rateLimit { remaining resetAt cost }"));
 assert.ok(snapshot.includes("Changed-file list exceeds the bounded GraphQL page"));
 assert.ok(snapshot.includes("Review-thread list exceeds the bounded GraphQL page"));
});

const {
  REPOSITORY_QUERY,
  captureRepositorySnapshot,
  buildTaskGraphSnapshot,
  buildBranchLifecycleSnapshot
} = require("../scripts/github-task-snapshot");

const sha = letter => letter.repeat(64);
const fence = String.fromCharCode(96).repeat(3);
const taskBody = number => [
  "<!-- agent-task:v1 -->",
  fence + "json",
  JSON.stringify({ schemaVersion: 1, issue: 1, integration: { pullRequest: number } }),
  fence,
  "<!-- /agent-task:v1 -->"
].join("\n");

function connection(nodes, hasNextPage = false, endCursor = null) {
  return { nodes, pageInfo: { hasNextPage, endCursor } };
}

function issue(number, body = "", state = "OPEN") {
  return {
    number, title: "Issue " + number, state, body,
    comments: connection([], false, null)
  };
}

function pull(number, body = "", state = "OPEN") {
  return {
    number,
    title: "PR " + number,
    state,
    body,
    isDraft: false,
    headRefName: "feature/" + number,
    headRefOid: sha("b"),
    headRepository: { nameWithOwner: "Afthen/wallet-money-tracker" },
    baseRefName: "main",
    baseRefOid: sha("a"),
    mergedAt: state === "CLOSED" || state === "MERGED" ? "2026-12-13T00:00:00Z" : null,
    mergeable: "MERGEABLE",
    reviewDecision: null,
    comments: connection([], false, null),
    reviews: connection([], false, null),
    reviewThreads: connection([], false, null),
    closingIssuesReferences: connection([])
  };
}

function eventCommitPage(number = 205) {
  return {
    repository: {
      pr0: {
        number,
        commits: connection([]),
        mergeCommit: null
      }
    },
    rateLimit: { remaining: 4700, resetAt: "2026-12-13T09:00:00Z", cost: 4 }
  };
}

function repositoryPage(issues, pulls, issueHasNext, issueCursor, pullHasNext, pullCursor) {
  return {
    repository: {
      defaultBranchRef: { name: "main", target: { oid: sha("a") } },
      issues: connection(issues, issueHasNext, issueCursor),
      pullRequests: connection(pulls, pullHasNext, pullCursor)
    },
    rateLimit: { remaining: 4900, resetAt: "2026-12-13T09:00:00Z", cost: 12 }
  };
}

function detailPage({ filesHasNext = false, threadsHasNext = false } = {}) {
  return {
    repository: {
      pr0: {
        number: 205,
        files: connection([{ path: "index.html" }, { path: "js/app.js" }], filesHasNext, filesHasNext ? "files-next" : null),
        reviewThreads: connection([{ isResolved: true }, { isResolved: false }], threadsHasNext, threadsHasNext ? "threads-next" : null)
      }
    },
    rateLimit: { remaining: 4800, resetAt: "2026-12-13T09:00:00Z", cost: 8 }
  };
}

function fakeGraphql(responses) {
  const calls = [];
  const graphql = async (query, variables) => {
    calls.push({ query, variables });
    const response = responses.shift();
    if (!response) throw new Error("Unexpected GraphQL call.");
    return response;
  };
  return { graphql, calls };
}


test("paginates the pull-request connection independently", async () => {
  const fake = fakeGraphql([
    repositoryPage([issue(1, taskBody(205))], [pull(205)], false, "issues-end", true, "pulls-page-1"),
    repositoryPage([], [pull(201, "", "MERGED")], false, "issues-end", false, "pulls-page-2"),
    detailPage(),
    eventCommitPage()
  ]);
  const snapshot = await captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" });
  assert.deepEqual(snapshot.pullRequests.map(item => item.number), [201, 205]);
  assert.equal(fake.calls.length, 4);
});

test("tracks task-bearing PR nodes even without an issue-level integration pointer", async () => {
  const fake = fakeGraphql([
    repositoryPage([issue(1)], [pull(205, taskBody(205))], false, "issues-end", false, "pulls-end"),
    detailPage(),
    eventCommitPage()
  ]);
  const snapshot = await captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" });
  const mapped = buildTaskGraphSnapshot(snapshot);
  assert.deepEqual(snapshot.trackedPullRequestNumbers, [205]);
  assert.ok(mapped.issues.some(item => item.number === 205 && item.isPullRequest === true));
  assert.equal(snapshot.pullRequests[0].changedPathsComplete, true);
});

test("captures paginated issues and PRs with bounded detail for tracked open candidates", async () => {
  const first = repositoryPage(
    [issue(1, taskBody(205))],
    [pull(205)],
    true,
    "issues-page-1",
    false,
    "pulls-page-1"
  );
  const second = repositoryPage(
    [issue(2, "ordinary issue")],
    [],
    false,
    "issues-page-2",
    false,
    "pulls-page-1"
  );
  const fake = fakeGraphql([first, second, detailPage(), eventCommitPage()]);
  const snapshot = await captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" });

  assert.equal(snapshot.defaultBranch, "main");
  assert.equal(snapshot.targetBranchSha, sha("a"));
  assert.deepEqual(snapshot.issues.map(item => item.number), [1, 2]);
  assert.deepEqual(snapshot.trackedPullRequestNumbers, [205]);
  assert.equal(snapshot.pullRequests.length, 1);
  assert.deepEqual(snapshot.pullRequests[0].changedPaths, ["index.html", "js/app.js"]);
  assert.equal(snapshot.pullRequests[0].changedPathsComplete, true);
  assert.equal(snapshot.pullRequests[0].unresolvedThreads, 1);
  assert.equal(snapshot.pullRequests[0].reviewDecision, "none");
  assert.equal(fake.calls.length, 4);
  assert.ok(fake.calls.every(call => call.query.includes("rateLimit")));
  assert.ok(fake.calls[0].query.includes("issues(first:100"));
  assert.ok(fake.calls[0].query.includes("pullRequests(first:100"));
  assert.ok(fake.calls[2].query.includes("pr0: pullRequest(number:205)"));
  assert.ok(fake.calls[3].query.includes("commits(first:100"));
  assert.ok(snapshot.rateLimit.remaining <= 4800);
});

test("task graph mapping preserves closed PR merge evidence and tracked changed paths", async () => {
  const fake = fakeGraphql([
    repositoryPage(
      [issue(1, taskBody(205))],
      [pull(205), pull(201, "", "CLOSED")],
      false,
      "issues-end",
      false,
      "pulls-end"
    ),
    detailPage(),
    eventCommitPage()
  ]);
  const captured = await captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" });
  const mapped = buildTaskGraphSnapshot(captured, sha("c"));
  const closed = mapped.pullRequests.find(item => item.number === 201);
  const open = mapped.pullRequests.find(item => item.number === 205);
  assert.equal(mapped.targetBranchSha, sha("c"));
  assert.equal(closed.state, "closed");
  assert.ok(closed.mergedAt);
  assert.equal(open.changedPathsComplete, true);
  assert.equal(open.headRef, "feature/205");
  assert.equal(open.baseRef, "main");
});

test("branch lifecycle mapping retains task metadata, real issue links, and superseder references", async () => {
  const prBody = "Closes #1 and #2\nSuperseded by #201";
  const linkedPr = pull(205, prBody);
  linkedPr.closingIssuesReferences = connection([{ number: 1 }, { number: 2 }]);
  const fake = fakeGraphql([
    repositoryPage(
      [issue(1, taskBody(205)), issue(2)],
      [linkedPr],
      false,
      "issues-end",
      false,
      "pulls-end"
    ),
    detailPage(),
      eventCommitPage()
  ]);
  const captured = await captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" });
  const mapped = buildBranchLifecycleSnapshot(captured, {
    branches: [{ name: "main", sha: sha("a") }, { name: "feature/205", sha: sha("b") }],
    comparisons: []
  });
  assert.deepEqual(mapped.validIssueNumbers, [1, 2]);
  assert.equal(mapped.issues.length, 1);
  assert.equal(mapped.issues[0].taskMetadata.integration.pullRequest, 205);
  assert.deepEqual(mapped.pullRequests[0].closingIssueNumbers, [1, 2]);
  assert.deepEqual(mapped.pullRequests[0].linkedIssueNumbers, [1, 2]);
  assert.deepEqual(mapped.pullRequests[0].supersededByPrNumbers, [201]);
  assert.equal(mapped.repositoryFullName, "Afthen/wallet-money-tracker");
});

test("fails closed when GitHub closing-issue relationship data is incomplete", async () => {
  const missing = pull(205);
  delete missing.closingIssuesReferences;
  const missingSnapshot = fakeGraphql([
    repositoryPage([issue(1, taskBody(205))], [missing], false, "issues-end", false, "pulls-end")
  ]);
  await assert.rejects(
    captureRepositorySnapshot({ graphql: missingSnapshot.graphql, owner: "Afthen", repo: "wallet-money-tracker" }),
    error => error.message.includes("closing-issue relationship data was incomplete")
  );

  const paginated = pull(205);
  paginated.closingIssuesReferences = connection([{ number: 1 }], true, "closing-page-2");
  const paginatedSnapshot = fakeGraphql([
    repositoryPage([issue(1, taskBody(205))], [paginated], false, "issues-end", false, "pulls-end")
  ]);
  await assert.rejects(
    captureRepositorySnapshot({ graphql: paginatedSnapshot.graphql, owner: "Afthen", repo: "wallet-money-tracker" }),
    error => error.message.includes("closing-issue relationships exceed the bounded page")
  );

  const dangling = pull(205);
  dangling.closingIssuesReferences = connection([{ number: 999 }]);
  const danglingSnapshot = fakeGraphql([
    repositoryPage([issue(1, taskBody(205))], [dangling], false, "issues-end", false, "pulls-end")
  ]);
  await assert.rejects(
    captureRepositorySnapshot({ graphql: danglingSnapshot.graphql, owner: "Afthen", repo: "wallet-money-tracker" }),
    error => error.message.includes("outside the complete repository issue snapshot")
  );

  const duplicate = pull(205);
  duplicate.closingIssuesReferences = connection([{ number: 1 }, { number: 1 }]);
  const duplicateSnapshot = fakeGraphql([
    repositoryPage([issue(1, taskBody(205))], [duplicate], false, "issues-end", false, "pulls-end")
  ]);
  await assert.rejects(
    captureRepositorySnapshot({ graphql: duplicateSnapshot.graphql, owner: "Afthen", repo: "wallet-money-tracker" }),
    error => error.message.includes("invalid or duplicate issue numbers")
  );
});

test("fails closed when a tracked PR changed-file connection is incomplete", async () => {
  const fake = fakeGraphql([
    repositoryPage([issue(1, taskBody(205))], [pull(205)], false, "issues-end", false, "pulls-end"),
    detailPage({ filesHasNext: true })
  ]);
  await assert.rejects(
    captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" }),
    error => error.message.includes("Changed-file list exceeds the bounded GraphQL page")
  );
});

test("fails closed when a tracked PR review-thread connection is incomplete", async () => {
  const fake = fakeGraphql([
    repositoryPage([issue(1, taskBody(205))], [pull(205)], false, "issues-end", false, "pulls-end"),
    detailPage({ threadsHasNext: true })
  ]);
  await assert.rejects(
    captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" }),
    error => error.message.includes("Review-thread list exceeds the bounded GraphQL page")
  );
});

test("fails closed when pagination claims another page without a cursor", async () => {
  const fake = fakeGraphql([
    repositoryPage([issue(1)], [], true, null, false, null)
  ]);
  await assert.rejects(
    captureRepositorySnapshot({ graphql: fake.graphql, owner: "Afthen", repo: "wallet-money-tracker" }),
    error => error.message.includes("issue pagination omitted its end cursor")
  );
});

test("the shared snapshot query uses GraphQL connections and rate-limit telemetry", () => {
  assert.ok(REPOSITORY_QUERY.includes("issues(first:100"));
  assert.ok(REPOSITORY_QUERY.includes("pullRequests(first:100"));
  assert.ok(REPOSITORY_QUERY.includes("states:[OPEN,CLOSED,MERGED]"));
  assert.ok(REPOSITORY_QUERY.includes("closingIssuesReferences(first:100)"));
  assert.ok(REPOSITORY_QUERY.includes("rateLimit { remaining resetAt cost }"));
  assert.equal(REPOSITORY_QUERY.includes("github.rest"), false);
});


test("branch lifecycle repository events do not cancel an in-flight main reconciliation", () => {
 const root=path.resolve(__dirname,"..");
 const caller=fs.readFileSync(path.join(root,".github/workflows/branch-lifecycle-audit.yml"),"utf8");
 const template=fs.readFileSync(path.join(root,".github/audit-caller-templates/branch-lifecycle-audit.yml"),"utf8");
 assert.equal(caller,template);
 assert.ok(caller.includes("cancel-in-progress: false"));
 assert.ok(caller.includes("pull_request:\n    branches: [main]"));
 assert.ok(caller.includes("types: [opened, synchronize, reopened, edited]"));
});

test("branch lifecycle caller delegates to the trusted reusable core with bounded triggers", () => {
  const root = path.resolve(__dirname, "..");
  const caller = fs.readFileSync(path.join(root, ".github/workflows/branch-lifecycle-audit.yml"), "utf8");
  const template = fs.readFileSync(path.join(root, ".github/audit-caller-templates/branch-lifecycle-audit.yml"), "utf8");
  const core = fs.readFileSync(path.join(root, ".github/workflows/branch-lifecycle-core.yml"), "utf8");
  assert.equal(caller, template);
  assert.ok(caller.includes("uses: Afthen/wallet-money-tracker/.github/workflows/branch-lifecycle-core.yml@main"));
  assert.ok(caller.includes("caller_event_name: ${{ github.event_name }}"));
  assert.ok(caller.includes("push:\n    branches: [main]"));
  assert.ok(caller.includes("schedule:"));
  assert.ok(caller.includes("create:"));
  assert.ok(caller.includes("delete:"));
  assert.equal(caller.includes("workflow_run:"), false);
  assert.equal(caller.includes("pull_request_target:"), false);
  assert.equal(caller.includes("steps:"), false);
  assert.ok(core.includes("Verify trusted caller workflow definition"));
  assert.ok(core.includes("sourceSha: validatorSha"));
  assert.ok(core.includes("subjectSha: context.payload.pull_request?.head?.sha || context.payload.workflow_run?.head_sha || context.sha"));
  assert.ok(core.includes("context.payload.workflow_run?.id"));
  assert.ok(core.includes("context.payload.workflow_run?.head_sha"));
  assert.ok(core.includes("process.env.CALLER_EVENT_NAME + ':' + String(eventObjectId)"));
});


test("classifies state-only registry refs outside cleanup and traceability gaps", () => {
  const sha = letter => letter.repeat(64);
  const report = buildBranchLifecycleReport({
    repositoryFullName: "Afthen/wallet-money-tracker",
    defaultBranch: "main",
    branches: [
      { name: "main", sha: sha("a") },
      { name: "agent-leases", sha: sha("b") },
      { name: "agent-reservations", sha: sha("c") }
    ],
    pullRequests: [],
    issues: [],
    validIssueNumbers: [],
    comparisons: [
      { branch: "agent-leases", status: "comparison-error", aheadBy: null, behindBy: null, changedPathCount: null, sensitivePathWarning: false },
      { branch: "agent-reservations", status: "comparison-error", aheadBy: null, behindBy: null, changedPathCount: null, sensitivePathWarning: false }
    ]
  });
  assert.equal(report.ok, true);
  assert.equal(report.summary.counts["system-state-ref"], 2);
  assert.equal(report.summary.cleanupCandidateCount, 0);
  assert.equal(report.summary.traceabilityGapCount, 0);
  for (const name of ["agent-leases", "agent-reservations"]) {
    const item = report.branches.find(branch => branch.name === name);
    assert.equal(item.status, "system-state-ref");
    assert.equal(item.safeForOwnerCleanup, false);
    assert.equal(item.traceabilityGap, false);
    assert.deepEqual(item.issueNumbers, []);
    assert.deepEqual(item.prNumbers, []);
  }
  assert.deepEqual(report.cleanupCandidates, []);
  assert.deepEqual(report.traceabilityGaps, []);
});

test("rejects task or PR ownership of a system-only registry ref", () => {
  const sha = letter => letter.repeat(64);
  const report = buildBranchLifecycleReport({
    repositoryFullName: "Afthen/wallet-money-tracker",
    defaultBranch: "main",
    branches: [
      { name: "main", sha: sha("a") },
      { name: "agent-leases", sha: sha("b") }
    ],
    pullRequests: [
      { number: 77, headRef: "agent-leases", headSha: sha("b"), state: "open", linkedIssueNumbers: [9] }
    ],
    issues: [
      { number: 9, state: "open", taskMetadata: { readiness: "active", checkpoint: { branch: "agent-leases" } } }
    ],
    validIssueNumbers: [9],
    comparisons: [
      { branch: "agent-leases", status: "comparison-error", aheadBy: null, behindBy: null, changedPathCount: null, sensitivePathWarning: false }
    ]
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some(error => error.includes("system state ref agent-leases")));
  assert.deepEqual(report.cleanupCandidates, []);
});


test("resolves conventional branch-name issue references only to real issues", () => {
  const snapshot = fixture();
  snapshot.issues[0].state = "closed";
  snapshot.branches.push({ name: "feat/7-historical-task", sha: "h1" });
  snapshot.branches.push({ name: "feat/999-nonexistent-task", sha: "n1" });
  const report = buildBranchLifecycleReport(snapshot);
  const linked = report.branches.find(branch => branch.name === "feat/7-historical-task");
  const unknown = report.branches.find(branch => branch.name === "feat/999-nonexistent-task");
  assert.deepEqual(linked.issueNumbers, [7]);
  assert.equal(linked.traceabilityGap, false);
  assert.deepEqual(unknown.issueNumbers, []);
  assert.equal(unknown.traceabilityGap, true);
});

test("recognizes the Level 1 workspace branch's trailing issue number", () => {
  const snapshot = fixture();
  snapshot.issues.push({ number: 239, state: "closed", taskMetadata: null });
  snapshot.validIssueNumbers.push(239);
  snapshot.branches.push({ name: "agent-workspace/level-1-239", sha: "w1" });
  const branch = buildBranchLifecycleReport(snapshot).branches.find(item => item.name === "agent-workspace/level-1-239");
  assert.deepEqual(branch.issueNumbers, [239]);
  assert.equal(branch.traceabilityGap, false);
});

test("an active PR may use its explicit branch-name issue reference only while that issue is open", () => {
  const snapshot = fixture();
  snapshot.branches.push({ name: "feat/7-active-task", sha: "active-sha" });
  snapshot.pullRequests.push({
    number: 6, state: "open", mergedAt: null, headRef: "feat/7-active-task",
    headSha: "active-sha", headRepo: "Afthen/wallet-money-tracker",
    linkedIssueNumbers: [], supersededByPrNumbers: []
  });
  const report = buildBranchLifecycleReport(snapshot);
  const branch = report.branches.find(item => item.name === "feat/7-active-task");
  assert.equal(report.ok, true);
  assert.deepEqual(branch.issueNumbers, [7]);
  assert.equal(branch.traceabilityGap, false);
});
