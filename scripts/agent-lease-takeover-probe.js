"use strict";
const fs=require("node:fs");
const policy=require("../config/agent-lease-takeover-probe.v1.json");
function output(values){fs.appendFileSync(process.env.GITHUB_OUTPUT,Object.entries(values).map(([k,v])=>k+"="+v).join("\n")+"\n");}
function readSeedEvidence(body){
 const marker=policy.trigger.markers.seedEvidence,start=String(body||"").indexOf(marker);
 if(start<0)throw Error("Missing exact seed evidence marker");
 const match=String(body).slice(start+marker.length).match(/```json\s*([\s\S]*?)\s*```/);
 if(!match)throw Error("Missing seed evidence JSON");
 const seed=JSON.parse(match[1]);
 if(!/^\d+$/.test(String(seed.workflowRunId||""))||!/^lease-[a-f0-9]{32}$/.test(String(seed.leaseId||""))||!Number.isSafeInteger(seed.fencingToken)||seed.fencingToken<1||typeof seed.expiresAt!=="string"||!Number.isFinite(Date.parse(seed.expiresAt)))throw Error("Malformed seed evidence");
 return seed;
}
function buildRequest({issueNumber,runId,runAttempt,sourceSha,seed}){
 return {taskId:"issue-"+issueNumber,executionId:"exec-"+runId+"-"+runAttempt,workflowRunId:String(runId),branch:"lease-takeover-probe",sourceSha,writeSet:policy.writeSet,sharedResources:[policy.resource],...(seed?{seedEvidence:seed}:{})};
}
async function readRegistry(github,context){
 const {owner,repo}=context.repo,ref=await github.rest.git.getRef({owner,repo,ref:"heads/agent-leases"});
 const file=await github.rest.repos.getContent({owner,repo,path:"registry.json",ref:ref.data.object.sha});
 return JSON.parse(Buffer.from(file.data.content,"base64").toString("utf8"));
}
async function requireGlobalEmpty({github,context}){
 const r=await readRegistry(github,context);
 if(!Array.isArray(r.activeLeases)||r.activeLeases.length!==0)throw Error("Preflight requires a globally empty activeLeases set; no mutation attempted.");
}
async function verifySeed({github,context,core,env}){
 if(env.ACQUIRED!=="true")throw Error("Seed acquire denied: "+(env.REASON||"unknown"));
 const id=env.LEASE_ID,token=Number(env.FENCING_TOKEN);
 if(!id||!Number.isSafeInteger(token)||token<1)throw Error("Invalid seed lease identity");
 const r=await readRegistry(github,context),lease=(r.activeLeases||[]).find(x=>x.leaseId===id&&Number(x.fencingToken)===token&&String(x.workflowRunId)===String(context.runId)&&(x.sharedResources||[]).includes(policy.resource));
 if(!lease||lease.expiresAt!==env.EXPIRES_AT)throw Error("Seed lease missing from persistent registry or expiry mismatch");
 const events=(r.audit||[]).filter(x=>x.operation==="acquire"&&x.leaseId===id&&String(x.workflowRunId)===String(context.runId)&&Number(x.fencingToken)===token);
 if(events.length!==1||events[0].occurredAt!==lease.acquiredAt)throw Error("Expected exactly one matching source acquisition event");
 const evidence={workflowRunId:String(context.runId),leaseId:id,fencingToken:token,expiresAt:lease.expiresAt};
 await core.summary.addHeading("Seed evidence for owner-only takeover probe").addRaw("Copy this exact JSON into the takeover issue under the agent-lease-takeover-seed:v1 marker after this seed run completes. The lease intentionally remains active until its fixed TTL expires.\n\n").addCodeBlock(JSON.stringify(evidence,null,2),"json").write();
}
async function preflightTakeover({github,context,env}){
 const runId=String(env.SEED_RUN_ID||""),id=env.SEED_LEASE_ID,token=Number(env.SEED_FENCING_TOKEN),expires=env.SEED_EXPIRES_AT;
 if(!/^\d+$/.test(runId)||!/^lease-[a-f0-9]{32}$/.test(id||"")||!Number.isSafeInteger(token)||token<1||!Number.isFinite(Date.parse(expires||"")))throw Error("Malformed seed preflight evidence; no mutation attempted.");
 const {owner,repo}=context.repo,run=await github.rest.actions.getWorkflowRun({owner,repo,run_id:Number(runId)});
 if(String(run.data.id)!==runId||run.data.status!=="completed"||run.data.conclusion!=="success")throw Error("Seed run is not terminal-success; no mutation attempted.");
 const r=await readRegistry(github,context),active=r.activeLeases||[];
 if(active.length!==1)throw Error("Exactly one globally active seed lease required; no mutation attempted.");
 const seed=active[0];
 if(seed.leaseId!==id||Number(seed.fencingToken)!==token||String(seed.workflowRunId)!==runId||seed.expiresAt!==expires||!(seed.sharedResources||[]).includes(policy.resource)||(seed.writeSet||[]).length!==0||Date.parse(seed.expiresAt)>Date.now())throw Error("Persistent seed lease identity/scope/expiry mismatch or lease not expired; no mutation attempted.");
 const acq=(r.audit||[]).filter(x=>x.operation==="acquire"&&x.leaseId===id&&String(x.workflowRunId)===runId&&Number(x.fencingToken)===token);
 const rel=(r.audit||[]).filter(x=>x.operation==="release"&&x.leaseId===id);
 if(acq.length!==1||rel.length!==0||acq[0].occurredAt!==seed.acquiredAt)throw Error("Seed history is not the exact unreleased acquisition; no mutation attempted.");
}
async function verifyTakeover({github,context,core,env}){
 const oldRunId=Number(env.SEED_RUN_ID),oldToken=Number(env.SEED_FENCING_TOKEN),newToken=Number(env.NEW_FENCING_TOKEN),newId=env.NEW_LEASE_ID;
 if(env.ACQUIRED!=="true"||env.EXPECTED_REASON!=="verified_expired_lease_takeover")throw Error("Verified expired-owner takeover was not acquired");
 if(!Number.isSafeInteger(newToken)||newToken<=oldToken||!/^lease-[a-f0-9]{32}$/.test(newId||""))throw Error("Invalid replacement lease identity or fencing token");
 const {owner,repo}=context.repo,run=await github.rest.actions.getWorkflowRun({owner,repo,run_id:oldRunId});
 if(run.data.status!=="completed"||run.data.conclusion!=="success")throw Error("Seed owner run is not terminal-success");
 const r=await readRegistry(github,context),events=r.audit||[];
 const match=(e,op,id,rid,t)=>e.operation===op&&e.leaseId===id&&String(e.workflowRunId)===String(rid)&&Number(e.fencingToken)===t;
 const ts=events.filter(e=>match(e,"takeover",env.SEED_LEASE_ID,oldRunId,oldToken)),as=events.filter(e=>match(e,"acquire",newId,context.runId,newToken));
 if(ts.length!==1||as.length!==1)throw Error("Expected exactly one exact takeover and acquire event");
 const active=r.activeLeases||[];
 if(active.length!==1||!active.some(x=>x.leaseId===newId&&Number(x.fencingToken)===newToken&&String(x.workflowRunId)===String(context.runId)))throw Error("Exactly the replacement lease must remain globally active");
 const ti=events.indexOf(ts[0]),ai=events.indexOf(as[0]);
 if(ai!==ti+1||!ts[0].eventId||!as[0].eventId||ts[0].eventId===as[0].eventId||Date.parse(ts[0].occurredAt)>Date.parse(as[0].occurredAt))throw Error("Takeover/acquire events must be unique, adjacent, and ordered");
 core.setOutput("verified","true");
}
async function verifyRelease({github,context,env}){
 const id=env.NEW_LEASE_ID,token=Number(env.NEW_FENCING_TOKEN),oldId=env.SEED_LEASE_ID,oldRun=String(env.SEED_RUN_ID),oldToken=Number(env.SEED_FENCING_TOKEN);
 const r=await readRegistry(github,context),events=r.audit||[],match=(e,op,lid,rid,t)=>e.operation===op&&e.leaseId===lid&&String(e.workflowRunId)===String(rid)&&Number(e.fencingToken)===t;
 const ts=events.filter(e=>match(e,"takeover",oldId,oldRun,oldToken)),as=events.filter(e=>match(e,"acquire",id,context.runId,token)),rs=events.filter(e=>match(e,"release",id,context.runId,token));
 if(ts.length!==1||as.length!==1||rs.length!==1)throw Error("Expected exactly one matching takeover/acquire/release event");
 if((r.activeLeases||[]).length!==policy.invariants.postReleaseActiveLeaseCount)throw Error("Final activeLeases set must be globally empty");
 const ix=[events.indexOf(ts[0]),events.indexOf(as[0]),events.indexOf(rs[0])];
 if(ix.some(x=>x<0)||!(ix[0]<ix[1]&&ix[1]<ix[2]))throw Error("Audit operations are not strictly ordered");
 const ids=[ts[0].eventId,as[0].eventId,rs[0].eventId];
 if(ids.some(x=>!x)||new Set(ids).size!==3)throw Error("Audit event IDs must be present and unique");
}
function cli(args,env){
 const command=args[0];
 if(command==="seed-request"){
  const req=buildRequest({issueNumber:env.ISSUE_NUMBER,runId:env.RUN_ID,runAttempt:env.RUN_ATTEMPT,sourceSha:env.SOURCE_SHA});
  output({request_b64:Buffer.from(JSON.stringify(req)).toString("base64"),ttl_seconds:policy.seedTtlSeconds});
 }else if(command==="takeover-request"){
  const seed=readSeedEvidence(env.ISSUE_BODY),req=buildRequest({issueNumber:env.ISSUE_NUMBER,runId:env.RUN_ID,runAttempt:env.RUN_ATTEMPT,sourceSha:env.SOURCE_SHA,seed});
  output({request_b64:Buffer.from(JSON.stringify(req)).toString("base64"),ttl_seconds:policy.takeoverTtlSeconds,seed_run_id:seed.workflowRunId,seed_lease_id:seed.leaseId,seed_fencing_token:seed.fencingToken,seed_expires_at:seed.expiresAt});
 }else throw Error("Unknown takeover probe command: "+command);
}
module.exports={policy,readSeedEvidence,buildRequest,requireGlobalEmpty,verifySeed,preflightTakeover,verifyTakeover,verifyRelease,cli};
if(require.main===module)cli(process.argv.slice(2),process.env);
