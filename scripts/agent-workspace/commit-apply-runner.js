"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const reservation = require("../agent-reservation-registry");
const { buildCommitPlan, verifyCreatedCommit, parsePatchPaths, assertCheckpointAdvanceAllowed, normalizeBranch } = require("./commit-apply");
const { verifyArtifact, safeRelativePath } = require("./verify-artifact");

function parseTaskMetadata(body) {
  if (typeof body !== "string") throw new Error("live issue body is required.");
  const start = "<!-- agent-task:v1 -->", end = "<!-- /agent-task:v1 -->";
  const a = body.indexOf(start), b = body.indexOf(end, a + start.length);
  if (a < 0 || b < 0 || body.indexOf(start, a + start.length) >= 0) throw new Error("issue must contain exactly one task metadata block.");
  const block = body.slice(a + start.length, b);
  const match = block.match(/^\s*```json([\s\S]*?)```\s*$/);
  if (!match) throw new Error("task metadata block must contain one JSON object.");
  const metadata = JSON.parse(match[1]);
  if (metadata.schemaVersion !== 1 || !Number.isSafeInteger(metadata.issue) || !Array.isArray(metadata.writeSet)) {
    throw new Error("task metadata does not satisfy the version 1 commit contract.");
  }
  return metadata;
}

function safeExtractArchive(archivePath, destination, execute = execFileSync) {
  const listing = execute("unzip", ["-Z", "-1", archivePath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
  if (!listing) throw new Error("workspace artifact ZIP is empty.");
  for (const entry of listing.split("\n")) {
    const normalized = entry.endsWith("/") ? entry.slice(0, -1) : entry;
    if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) throw new Error("artifact ZIP contains an absolute path.");
    safeRelativePath(normalized);
  }
  const verbose = execute("zipinfo", ["-l", archivePath], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (verbose.split("\n").some(line => /^l[rwx-]{9}\s/.test(line))) throw new Error("artifact ZIP contains a symbolic link.");
  execute("unzip", ["-q", archivePath, "-d", destination], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return listing.split("\n").length;
}

function assertActiveReservation(registryValue,input){
 const registry=reservation.validateRegistry(registryValue),matches=registry.reservations.filter(item=>item.reservationId===input.reservationId);
 if(matches.length!==1)throw new Error("the exact durable task reservation is not active.");
 const active=matches[0];
 if(active.fencingToken!==input.fencingToken||active.taskId!=="issue-"+input.issue||active.branch!==input.branch||
    JSON.stringify(active.writeSet)!==JSON.stringify(input.writeSet)||JSON.stringify(active.sharedResources)!==JSON.stringify(input.sharedResources)||
    active.sourceSha!==input.sourceSha||active.targetBranchSha!==input.targetBranchSha||
    active.checkpoint.checkpointSha!==input.checkpointSha)throw new Error("durable reservation identity, fencing token, checkpoint, or write set changed.");
 return active;
}
function sameArray(left,right){return JSON.stringify(left)===JSON.stringify(right);}
function commitTrailer(message,name){
 const found=String(message||"").split(/\r?\n/).filter(line=>line.startsWith(name+": "));
 if(found.length!==1)throw new Error("commit must contain exactly one "+name+" trailer.");
 return found[0].slice(name.length+2);
}
function verifyCheckpointReconciliation(commit,expected){
 if(commit.sha!==expected.branchHeadSha||commit.branch!==expected.branch||commit.parentShas.length!==1||commit.parentShas[0]!==expected.expectedCheckpointSha)
  throw new Error("branch head is not the exact direct child of the recorded durable checkpoint.");
 const fields={
  "Task-Id":"issue-"+expected.issue,
  "Reservation-Id":expected.reservationId,
  "Fencing-Token":String(expected.fencingToken),
  "Source-SHA":expected.sourceSha,
  "Target-Branch-SHA":expected.targetBranchSha,
  "Checkpoint-SHA":expected.expectedCheckpointSha
 };
 for(const [name,value] of Object.entries(fields))if(commitTrailer(commit.message,name)!==value)throw new Error("checkpoint reconciliation commit trailer mismatch: "+name);
 const executionId=commitTrailer(commit.message,"Execution-Id"),eventId=commitTrailer(commit.message,"Event-Id"),runId=commitTrailer(commit.message,"Run-Id"),occurredAt=commitTrailer(commit.message,"Occurred-At");
 if(!executionId||!eventId||!/^\d+$/.test(runId)||!Number.isFinite(Date.parse(occurredAt))||new Date(occurredAt).toISOString()!==occurredAt||commit.committerDate!==occurredAt)
  throw new Error("checkpoint reconciliation commit source-event provenance is invalid.");
 if(!commit.paths.length||commit.paths.some(file=>!expected.writeSet.includes(file)))throw new Error("checkpoint reconciliation commit changed paths outside the reserved write set.");
 return {sourceSha:expected.sourceSha,expectedCheckpointSha:expected.expectedCheckpointSha,checkpointSha:commit.sha};
}
function buildPushArgs(branchValue,commitSha,expectedHeadSha){
 const branch=normalizeBranch(branchValue);
 if(branch==="refs/heads/main"||branch==="refs/heads/agent-reservations")throw new Error("protected branches cannot receive workspace commits.");
 if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commitSha||"")||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(expectedHeadSha||""))throw new Error("commit push requires exact commit and expected-old SHA values.");
 return ["push","origin","--force-with-lease="+branch+":"+expectedHeadSha.toLowerCase(),commitSha.toLowerCase()+":"+branch];
}
function run(command, args, options = {}) {
  const result = execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    ...options
  });
  return Buffer.isBuffer(result) ? result : result.trimEnd();
}

function git(workspace, args, options = {}) {
  return run("git", ["-C", workspace, ...args], options);
}

function parseCommit(workspace, sha) {
  const raw = git(workspace, ["cat-file", "-p", sha]);
  const lines = raw.split("\n");
  const tree = lines.find(line => line.startsWith("tree "))?.slice(5);
  const parents = lines.filter(line => line.startsWith("parent ")).map(line => line.slice(7));
  const committer = lines.find(line => line.startsWith("committer "));
  const dateMatch = committer && committer.match(/> (\d+) ([+-]\d{4})$/);
  const committerDate = dateMatch
    ? new Date(Number(dateMatch[1]) * 1000).toISOString()
    : null;
  const separator = raw.indexOf("\n\n");
  const message = separator >= 0 ? raw.slice(separator + 2).trimEnd() : "";
  const paths = git(workspace, ["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", sha]).split("\n").filter(Boolean).sort();
  return { branch: "refs/heads/" + git(workspace, ["branch", "--show-current"]), sha, parentShas: parents, treeSha: tree, committerDate, message, paths };
}

async function main(env = process.env, deps = {}) {
  const execute=deps.execFileSync||execFileSync;
  const command=(cmd,args,options={})=>{const result=execute(cmd,args,{encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:64*1024*1024,...options});return Buffer.isBuffer(result)?result:result.trimEnd();};
  const repo=env.GITHUB_REPOSITORY||"",writerRunId=String(env.GITHUB_RUN_ID||"");
  const sourceRunId=String(env.SOURCE_RUN_ID||""),sourceRunAttempt=String(env.SOURCE_RUN_ATTEMPT||"1");
  const issueNumber=Number(env.ISSUE_NUMBER),workspace=path.resolve(env.WORKSPACE_DIR||"");
  const artifactDirectory=path.resolve(env.ARTIFACT_DIR||""),archivePath=path.resolve(env.ARTIFACT_ARCHIVE||"");
  const reservationId=env.RESERVATION_ID||"",fencingToken=Number(env.FENCING_TOKEN);
  const targetBranchSha=env.TARGET_BRANCH_SHA||"",checkpointSha=env.CHECKPOINT_SHA||"";
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)||!/^\d+$/.test(writerRunId)||!Number.isSafeInteger(issueNumber)||issueNumber<1||
     !workspace||!artifactDirectory||!archivePath||!reservationId||!Number.isSafeInteger(fencingToken)||fencingToken<1||
     !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(checkpointSha)||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(targetBranchSha))
    throw new Error("commit-apply writer identity and paths are incomplete.");
  if(sourceRunId&&!/^\d+$/.test(sourceRunId)||sourceRunId&&!/^\d+$/.test(sourceRunAttempt))throw new Error("source run IDs must be numeric when supplied.");
  if(env.GITHUB_ACTOR!==env.REPOSITORY_OWNER)throw new Error("commit application is restricted to an owner-triggered workflow.");
  const api=endpoint=>JSON.parse(command("gh",["api","--hostname","github.com","repos/"+repo+"/"+endpoint]));
  const issue=api("issues/"+issueNumber);
  if(issue.state!=="open"||issue.user?.login!==env.REPOSITORY_OWNER||!String(issue.title||"").startsWith("[AGENT WORKSPACE]"))throw new Error("live issue authorization/state no longer permits commit application.");
  const task=parseTaskMetadata(issue.body);
  if(task.issue!==issueNumber)throw new Error("live task metadata does not match the requested issue.");
  const branch=normalizeBranch(task.checkpoint?.branch);
  if(branch==="refs/heads/main"||branch==="refs/heads/agent-reservations")throw new Error("protected refs cannot receive workspace commits.");
  const branchName=branch.slice("refs/heads/".length);
  const registryResponse=api("contents/registry.json?ref=agent-reservations");
  const registry=JSON.parse(Buffer.from(registryResponse.content,"base64").toString("utf8"));
  const matches=reservation.validateRegistry(registry).reservations.filter(item=>item.reservationId===reservationId);
  if(matches.length!==1)throw new Error("exact durable reservation is not active.");
  const active=matches[0];
  const taskPaths=[...new Set(task.writeSet||[])].sort(),taskResources=[...new Set(task.sharedResources||[])].sort();
  if(active.taskId!=="issue-"+issueNumber||active.ownerId!==env.REPOSITORY_OWNER.toLowerCase()||active.branch!==branch||
     active.fencingToken!==fencingToken||active.sourceSha!==task.checkpoint.base||active.targetBranchSha!==targetBranchSha||
     active.checkpoint.checkpointSha!==checkpointSha||taskPaths.some(item=>!active.writeSet.includes(item))||
     taskResources.some(item=>!active.sharedResources.includes(item)))throw new Error("active reservation does not match the live task owner, branch, checkpoint, or declared resources.");
  const targetRef=api("git/ref/heads/"+encodeURIComponent(branchName).replaceAll("%2F","/"));
  const currentSha=targetRef.object?.sha;
  const localHead=command("git",["-C",workspace,"rev-parse","HEAD"]);
  if(localHead!==currentSha)throw new Error("writer checkout does not match the exact live task-branch head.");
  if(currentSha!==checkpointSha){
    const priorCommit=parseCommit(workspace,currentSha);
    const advance=verifyCheckpointReconciliation(priorCommit,{branch,branchHeadSha:currentSha,expectedCheckpointSha:checkpointSha,issue:issueNumber,
      reservationId,fencingToken,sourceSha:active.sourceSha,targetBranchSha:active.targetBranchSha,writeSet:active.writeSet});
    const output={status:"checkpoint-reconciliation-required",issue:issueNumber,branch,reservationId,fencingToken,checkpointAdvance:advance};
    process.stdout.write(JSON.stringify(output,null,2)+"\n");return output;
  }
  if(task.readiness!=="active")throw new Error("blocked tasks cannot create new commits; only an already-pushed checkpoint may be reconciled.");
  if(!sourceRunId)throw new Error("source_run_id is required when the task branch is already at its recorded checkpoint.");
  const sourceRun=api("actions/runs/"+sourceRunId);
  if(sourceRun.status!=="completed"||sourceRun.conclusion!=="success"||sourceRun.head_branch!=="main"||sourceRun.actor?.login!==env.REPOSITORY_OWNER||
     sourceRun.path!==".github/workflows/agent-workspace.yml"||!["issues","workflow_dispatch"].includes(sourceRun.event)||String(sourceRun.run_attempt)!==sourceRunAttempt)
    throw new Error("source workspace run is not a successful owner-triggered main-branch run.");
  const artifactList=api("actions/runs/"+sourceRunId+"/artifacts"),artifactName="agent-workspace-"+sourceRunId+"-"+sourceRunAttempt;
  const artifactMatches=(artifactList.artifacts||[]).filter(item=>item.name===artifactName&&!item.expired);
  if(artifactMatches.length!==1||!artifactMatches[0].digest)throw new Error("exact source workspace artifact is missing, expired, duplicated, or has no API digest.");
  const artifact=artifactMatches[0];
  const zip=command("gh",["api","--hostname","github.com","repos/"+repo+"/actions/artifacts/"+artifact.id+"/zip"],{encoding:"buffer"});
  fs.mkdirSync(path.dirname(archivePath),{recursive:true});fs.writeFileSync(archivePath,zip);
  fs.rmSync(artifactDirectory,{recursive:true,force:true});fs.mkdirSync(artifactDirectory,{recursive:true});
  safeExtractArchive(archivePath,artifactDirectory,execute);
  const requestArtifact=JSON.parse(fs.readFileSync(path.join(artifactDirectory,"request.json"),"utf8"));
  const resultArtifact=JSON.parse(fs.readFileSync(path.join(artifactDirectory,"result.json"),"utf8"));
  const commitIntent=JSON.parse(fs.readFileSync(path.join(artifactDirectory,"commit-intent.json"),"utf8"));
  if(requestArtifact.status!=="accepted"||resultArtifact.status!=="success"||commitIntent.schemaVersion!==1||
     String(commitIntent.runId)!==sourceRunId||String(commitIntent.runAttempt)!==sourceRunAttempt||
     String(requestArtifact.execution?.runId)!==sourceRunId||commitIntent.executionId!==requestArtifact.execution?.executionId||
     commitIntent.sourceEventId!==requestArtifact.execution?.eventId||!/^commit-[0-9]+-[0-9]+$/.test(commitIntent.commitEventId)||
     !Number.isFinite(Date.parse(commitIntent.occurredAt))||new Date(commitIntent.occurredAt).toISOString()!==commitIntent.occurredAt)
    throw new Error("source artifact or persisted commit intent does not match the exact successful workspace run.");
  const taskDefinitions=JSON.parse(fs.readFileSync(path.join(__dirname,"tasks.json"),"utf8"));
  const taskDefinition=taskDefinitions.tasks[requestArtifact.taskId];
  if(!taskDefinition)throw new Error("artifact task profile is not registered in the trusted task manifest.");
  const writeSet=[...new Set([...task.writeSet,...(taskDefinition.outputPaths||[])])].sort();
  const sharedResources=[...new Set([...(task.sharedResources||[]),...(taskDefinition.sharedResources||[])])].sort();
  if(!sameArray(writeSet,active.writeSet)||!sameArray(sharedResources,active.sharedResources))throw new Error("artifact task profile differs from the exact durable reservation write set.");
  const verified=await verifyArtifact({artifactDirectory,archivePath,expectedArchiveSha256:artifact.digest});
  assertActiveReservation(registry,{reservationId,fencingToken,issue:issueNumber,branch,writeSet,sharedResources,
    sourceSha:requestArtifact.sourceSha,targetBranchSha,checkpointSha});
  if(requestArtifact.sourceSha!==active.sourceSha||requestArtifact.commitSha!==checkpointSha)throw new Error("workspace artifact source/checkpoint SHAs differ from the active durable reservation.");
  const headCommit=parseCommit(workspace,currentSha);
  if(headCommit.message.includes("Event-Id: "+commitIntent.commitEventId)){
    const alreadyApplied=headCommit.parentShas.length===1&&headCommit.parentShas[0]===commitTrailer(headCommit.message,"Checkpoint-SHA")&&
      commitTrailer(headCommit.message,"Task-Id")==="issue-"+issueNumber&&commitTrailer(headCommit.message,"Reservation-Id")===reservationId&&
      commitTrailer(headCommit.message,"Fencing-Token")===String(fencingToken)&&commitTrailer(headCommit.message,"Source-SHA")===requestArtifact.sourceSha&&
      commitTrailer(headCommit.message,"Target-Branch-SHA")===targetBranchSha&&headCommit.paths.length&&headCommit.paths.every(file=>writeSet.includes(file));
    if(!alreadyApplied)throw new Error("same Event-Id exists at the reservation checkpoint but its commit metadata or write set differs.");
    const output={status:"already-applied",issue:issueNumber,branch,reservationId,fencingToken,commitSha:currentSha};
    process.stdout.write(JSON.stringify(output,null,2)+"\n");return output;
  }
  if(command("git",["-C",workspace,"status","--porcelain"]))throw new Error("writer checkout must be clean before applying an artifact patch.");
  const patch=fs.readFileSync(path.join(artifactDirectory,"workspace.patch"),"utf8"),patchPaths=parsePatchPaths(patch);
  if(patchPaths.some(value=>!writeSet.includes(value)))throw new Error("workspace patch exceeds the exact reserved write set.");
  command("git",["-C",workspace,"apply","--cached","--check",path.join(artifactDirectory,"workspace.patch")]);
  command("git",["-C",workspace,"apply","--cached",path.join(artifactDirectory,"workspace.patch")]);
  const expectedTreeSha=command("git",["-C",workspace,"write-tree"]);
  const input={task:{issue:issueNumber,issueState:issue.state,readiness:task.readiness,branch,writeSet,sharedResources,checkpoint:task.checkpoint},
    reservationRegistry:registry,reservationId,fencingToken,targetRef:{ref:branch,sha:currentSha},artifactDirectory,archivePath,
    expectedArchiveSha256:artifact.digest,expectedTreeSha,commitTimestamp:commitIntent.occurredAt,commitEventId:commitIntent.commitEventId};
  const plan=await buildCommitPlan(input);
  if(plan.action!=="apply"||plan.parentSha!==checkpointSha)throw new Error("commit plan did not authorize a new exact-checkpoint commit.");
  const messageFile=path.join(os.tmpdir(),"wallet-commit-message-"+writerRunId);
  fs.writeFileSync(messageFile,plan.message+"\n");
  const commitSha=command("git",["-C",workspace,"commit-tree",expectedTreeSha,"-p",checkpointSha,"-F",messageFile],{
    env:{...process.env,GIT_AUTHOR_NAME:"Wallet Governance",GIT_AUTHOR_EMAIL:"wallet-governance@users.noreply.github.com",
      GIT_COMMITTER_NAME:"Wallet Governance",GIT_COMMITTER_EMAIL:"wallet-governance@users.noreply.github.com",
      GIT_AUTHOR_DATE:commitIntent.occurredAt,GIT_COMMITTER_DATE:commitIntent.occurredAt}
  });
  const created=parseCommit(workspace,commitSha);verifyCreatedCommit({...plan,expectedCommitSha:commitSha},created);
  const latestRegistryResponse=api("contents/registry.json?ref=agent-reservations");
  const latestRegistry=JSON.parse(Buffer.from(latestRegistryResponse.content,"base64").toString("utf8"));
  assertActiveReservation(latestRegistry,{reservationId,fencingToken,issue:issueNumber,branch,writeSet,sharedResources,
    sourceSha:requestArtifact.sourceSha,targetBranchSha,checkpointSha});
  const latestRef=api("git/ref/heads/"+encodeURIComponent(branchName).replaceAll("%2F","/"));
  if(latestRef.object?.sha!==checkpointSha)throw new Error("task branch moved during commit preparation; refusing a non-fast-forward update.");
  command("git",["-C",workspace,...buildPushArgs(branch,commitSha,checkpointSha)]);
  const confirmedRef=api("git/ref/heads/"+encodeURIComponent(branchName).replaceAll("%2F","/"));
  if(confirmedRef.object?.sha!==commitSha)throw new Error("GitHub target ref does not resolve to the exact created commit after push.");
  assertCheckpointAdvanceAllowed({writerStatus:"completed",writerConclusion:"success",expectedCheckpointSha:checkpointSha,branchHeadSha:confirmedRef.object.sha,commitSha,fencingToken});
  const output={status:"committed",issue:issueNumber,branch,parentSha:checkpointSha,commitSha,treeSha:expectedTreeSha,paths:plan.paths,
    reservationId,fencingToken,checkpointAdvance:{sourceSha:requestArtifact.sourceSha,expectedCheckpointSha:checkpointSha,checkpointSha:commitSha},
    targetBranchSha,artifact:verified,commitEventId:commitIntent.commitEventId,sourceRunId,sourceRunAttempt};
  process.stdout.write(JSON.stringify(output,null,2)+"\n");return output;
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(String(error.stack || error) + "\n");
    process.exitCode = 1;
  });
}

module.exports = { parseTaskMetadata, assertActiveReservation, parseCommit, safeExtractArchive, buildPushArgs, verifyCheckpointReconciliation, main };
