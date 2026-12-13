const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {buildBranchLifecycleReport,compareLocalRefs}=require("../scripts/branch-lifecycle-report");
const os=require("node:os"),{execFileSync}=require("node:child_process");
const fixture=()=>JSON.parse(fs.readFileSync(path.join(__dirname,"fixtures/branch-lifecycle/representative.json"),"utf8"));
test("classifies exact merged PR heads as owner-side cleanup candidates",()=>{const r=buildBranchLifecycleReport(fixture());const b=r.branches.find(x=>x.name==="feature/merged");assert.equal(b.status,"merged-pr");assert.equal(b.safeForOwnerCleanup,true);assert.deepEqual(b.prNumbers,[1]);});
test("requires an explicit merged superseder for closed unmerged PR branches",()=>{const r=buildBranchLifecycleReport(fixture());const b=r.branches.find(x=>x.name==="feature/superseded");assert.equal(b.status,"superseded-closed-pr");assert.equal(b.safeForOwnerCleanup,true);assert.ok(b.reason.includes("#3"));});
test("keeps closed PR branches when the superseder is missing or unmerged",()=>{const s=fixture();s.pullRequests[1].supersededByPrNumbers=[999];const r=buildBranchLifecycleReport(s);const b=r.branches.find(x=>x.name==="feature/superseded");assert.equal(b.status,"closed-unmerged-preserve");assert.equal(b.safeForOwnerCleanup,false);});
test("classifies open PR branches as active",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/active");assert.equal(b.status,"active-pr");assert.equal(b.safeForOwnerCleanup,false);});
test("preserves branches with commits after the associated PR head",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/post-pr-commit");assert.equal(b.status,"branch-tip-after-pr-head");assert.equal(b.safeForOwnerCleanup,false);});
test("maps task-owned branches without PRs to their issue metadata",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/task-owned");assert.equal(b.status,"task-owned-no-pr");assert.deepEqual(b.issueNumbers,[7]);});
test("preserves untracked branches with unique commits",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/orphan");assert.equal(b.status,"untracked-with-unique-commits");assert.equal(b.aheadBy,3);assert.equal(b.safeForOwnerCleanup,false);});
test("surfaces branches already contained in main as cleanup candidates",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/ancestor");assert.equal(b.status,"fully-contained-in-main");assert.equal(b.safeForOwnerCleanup,true);});
test("redacts sensitive-looking changed paths while retaining a warning flag",()=>{const s=fixture();s.comparisons[2].sensitivePathWarning=true;const r=buildBranchLifecycleReport(s);const b=r.branches.find(x=>x.name==="feature/sensitive");assert.equal(b.sensitivePathWarning,true);assert.equal(JSON.stringify(r).includes("plaintext"),false);});
test("reports deterministic branch and cleanup totals",()=>{const r=buildBranchLifecycleReport(fixture());assert.equal(r.ok,true);assert.equal(r.summary.nonMainBranches,9);assert.equal(r.summary.cleanupCandidateCount,4);assert.deepEqual(r.cleanupCandidates.map(x=>x.name),["feature/ancestor","feature/merged","feature/replacement","feature/superseded"]);});
test("rejects duplicate branch refs and missing default branch",()=>{const s=fixture();s.branches.push({...s.branches[1]});s.branches=s.branches.filter(x=>x.name!=="main");const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false);assert.ok(r.errors.some(x=>x.includes("duplicate branch name")));assert.ok(r.errors.some(x=>x.includes("default branch is missing")));});

test("does not classify a failed main comparison as safe cleanup",()=>{const s=fixture();s.comparisons.push({branch:"feature/unavailable",status:"comparison-error",aheadBy:null,behindBy:null,changedPathCount:null,sensitivePathWarning:false});s.branches.push({name:"feature/unavailable",sha:"u1"});const b=buildBranchLifecycleReport(s).branches.find(x=>x.name==="feature/unavailable");assert.equal(b.status,"untracked-comparison-error");assert.equal(b.safeForOwnerCleanup,false);});
test("fails closed when task metadata parsing fails",()=>{const s=fixture();s.issues.push({number:8,state:"open",taskMetadataError:true});const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false);assert.deepEqual(r.cleanupCandidates,[]);assert.ok(r.errors.some(x=>x.includes("could not be parsed")));});
test("queued and blocked tasks using main as a base checkpoint do not claim the default branch",()=>{for(const readiness of ["queued","blocked"]){const s=fixture();s.issues.push({number:8,state:"open",taskMetadata:{...s.issues[0].taskMetadata,issue:8,readiness,checkpoint:{...s.issues[0].taskMetadata.checkpoint,branch:"main"}}});const r=buildBranchLifecycleReport(s);assert.equal(r.ok,true,readiness);assert.deepEqual(r.errors,[]);}});
test("active and ready tasks cannot claim the default branch instead of an isolated feature branch",()=>{for(const readiness of ["active","ready"]){const s=fixture();s.issues.push({number:8,state:"open",taskMetadata:{...s.issues[0].taskMetadata,issue:8,readiness,checkpoint:{...s.issues[0].taskMetadata.checkpoint,branch:"main"}}});const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false,readiness);assert.ok(r.errors.some(x=>x.includes("active or ready task cannot own the default branch")));}});
test("branch lifecycle workflow propagates reporter failure through tee",()=>{const workflow=fs.readFileSync(path.join(__dirname,"..",".github","workflows","branch-lifecycle-audit.yml"),"utf8");assert.match(workflow,/run: set -o pipefail; node scripts\/branch-lifecycle-report\.js .*\| tee \/tmp\/branch-lifecycle-report\.json/);});
test("fails closed when multiple tasks claim the same branch",()=>{const s=fixture();s.issues.push({number:8,state:"open",taskMetadata:{...s.issues[0].taskMetadata,issue:8}});const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false);assert.deepEqual(r.cleanupCandidates,[]);assert.ok(r.errors.some(x=>x.includes("multiple task issues own branch")));});

test("filters PR-number and nonexistent references against real issue numbers",()=>{const s=fixture();s.validIssueNumbers=[7,100,102];s.pullRequests[3].linkedIssueNumbers=[4,999,102];const r=buildBranchLifecycleReport(s);const b=r.branches.find(x=>x.name==="feature/active");assert.deepEqual(b.issueNumbers,[102]);assert.equal(b.traceabilityGap,false);});
test("uses task checkpoint ownership as an issue link",()=>{const b=buildBranchLifecycleReport(fixture()).branches.find(x=>x.name==="feature/task-owned");assert.deepEqual(b.issueNumbers,[7]);assert.equal(b.traceabilityGap,false);});
test("reports historical merged and superseded branches without issue links",()=>{const s=fixture();s.pullRequests[0].linkedIssueNumbers=[];s.pullRequests[1].linkedIssueNumbers=[];const r=buildBranchLifecycleReport(s);assert.equal(r.ok,true);assert.ok(r.traceabilityGaps.some(x=>x.name==="feature/merged"));assert.ok(r.traceabilityGaps.some(x=>x.name==="feature/superseded"));});

test("fails when an active PR has no real issue link",()=>{const s=fixture();s.pullRequests[3].linkedIssueNumbers=[999];const r=buildBranchLifecycleReport(s);assert.equal(r.ok,false);assert.ok(r.errors.some(x=>x.includes("active PR branch feature/active")));assert.ok(r.traceabilityGaps.some(x=>x.name==="feature/active"));});
test("passes when an active PR references a real issue",()=>{const s=fixture();s.pullRequests[3].linkedIssueNumbers=[102];const r=buildBranchLifecycleReport(s);assert.equal(r.ok,true);assert.equal(r.branches.find(x=>x.name==="feature/active").traceabilityGap,false);});

test("closed task issues remain historical traceability without reserving active ownership",()=>{const s=fixture();s.issues[0].state="closed";const r=buildBranchLifecycleReport(s);const b=r.branches.find(x=>x.name==="feature/task-owned");assert.equal(b.traceabilityGap,false);assert.deepEqual(b.issueNumbers,[7]);assert.equal(b.status,"historically-owned-no-pr");});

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
test("CI workflows use exact checkout and local Git instead of per-file/per-branch REST retrieval",()=>{
 const root=path.join(__dirname,"..");
 const ui=fs.readFileSync(path.join(root,".github","workflows","ui-quality.yml"),"utf8");
 const regression=fs.readFileSync(path.join(root,".github","workflows","test.yml"),"utf8");
 const graph=fs.readFileSync(path.join(root,".github","workflows","agent-task-graph.yml"),"utf8");
 const branches=fs.readFileSync(path.join(root,".github","workflows","branch-lifecycle-audit.yml"),"utf8");
 const deploy=fs.readFileSync(path.join(root,".github","workflows","deploy-pages.yml"),"utf8");
 for(const workflow of [ui,regression,graph,branches,deploy]) assert.ok(workflow.includes("actions/checkout@v4"));
 assert.ok(ui.includes('git checkout --detach "$UI_QUALITY_SHA"'));
 assert.ok(deploy.includes('git checkout --detach "$GITHUB_SHA"'));
 for(const workflow of [regression,graph,branches]) {
  assert.ok(workflow.includes("refs/pull/{0}/merge"));
  assert.ok(workflow.includes('git checkout --detach "$GITHUB_SHA"'));
 }
 for(const workflow of [ui,regression,graph,branches,deploy]) {
  const config=workflow.indexOf("git config --global init.defaultObjectFormat sha256");
  const checkout=workflow.indexOf("actions/checkout@v4");
  assert.ok(config>=0&&config<checkout,"SHA-256 Git initialization must precede checkout");
 }
 for(const workflow of [ui,regression,graph,branches,deploy]) assert.equal(workflow.includes("repos.getContent"),false);
 assert.equal(regression.includes("compareCommits"),false);
 assert.equal(branches.includes("compareCommitsWithBasehead"),false);
 assert.ok(regression.includes('["diff", "--name-only", "-z"'));
 assert.ok(branches.includes("compareLocalRefs"));
});

test("task-graph and branch-lifecycle inventories use a shared bounded GraphQL snapshot",()=>{
 const root=path.join(__dirname,"..");
 const graph=fs.readFileSync(path.join(root,".github","workflows","agent-task-graph.yml"),"utf8");
 const branches=fs.readFileSync(path.join(root,".github","workflows","branch-lifecycle-audit.yml"),"utf8");
 const snapshot=fs.readFileSync(path.join(root,"scripts","github-task-snapshot.js"),"utf8");
 for(const workflow of [graph,branches]) {
  assert.ok(workflow.includes("captureRepositorySnapshot"));
  assert.equal(workflow.includes("github.paginate"),false);
  assert.equal(workflow.includes("github.rest."),false);
 }
 assert.ok(branches.includes("for-each-ref"));
 assert.ok(snapshot.includes("pullRequests(first:100"));
 assert.ok(snapshot.includes("pageInfo { hasNextPage endCursor }"));
 assert.ok(snapshot.includes("rateLimit { remaining resetAt cost }"));
 assert.ok(snapshot.includes("Changed-file list exceeds the bounded GraphQL page"));
 assert.ok(snapshot.includes("Review-thread list exceeds the bounded GraphQL page"));
});
