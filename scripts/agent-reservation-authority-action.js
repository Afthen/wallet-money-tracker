"use strict";
const authority=require("./agent-reservation-authority");
function parseJson(value,label) {
 if(typeof value!=="string"||!value.trim()) throw new Error(label+" is required.");
 try { return JSON.parse(value); } catch { throw new Error(label+" must be valid JSON."); }
}
function commitTrailer(message,name){
 const found=String(message||"").split(/\r?\n/).filter(line=>line.startsWith(name+": "));
 if(found.length!==1)throw new Error("checkpoint commit must contain exactly one "+name+" trailer.");
 return found[0].slice(name.length+2);
}
async function verifyCheckpointCommit({github,owner,repo,reservation,checkpoint}){
 const currentCheckpointSha=reservation.checkpoint.checkpointSha;
 const alreadyAdvanced=currentCheckpointSha===checkpoint.checkpointSha;
 if(checkpoint.sourceSha!==reservation.sourceSha||(!alreadyAdvanced&&checkpoint.expectedCheckpointSha!==currentCheckpointSha))
  throw new Error("checkpoint advancement does not match the immutable source and exact prior reservation checkpoint.");
 const branchName=reservation.branch.slice("refs/heads/".length);
 const {data:branch}=await github.rest.git.getRef({owner,repo,ref:"heads/"+branchName});
 if(branch.object?.sha!==checkpoint.checkpointSha)throw new Error("task branch head is not the exact proposed checkpoint commit.");
 const {data:commit}=await github.rest.repos.getCommit({owner,repo,ref:checkpoint.checkpointSha});
 if(commit.sha!==checkpoint.checkpointSha||!Array.isArray(commit.parents)||commit.parents.length!==1||commit.parents[0].sha!==checkpoint.expectedCheckpointSha)
  throw new Error("checkpoint commit must be the exact direct child of the recorded reservation checkpoint.");
 const message=commit.commit?.message||"",occurredAt=commitTrailer(message,"Occurred-At");
 const expected={"Task-Id":reservation.taskId,"Reservation-Id":reservation.reservationId,"Fencing-Token":String(reservation.fencingToken),
  "Source-SHA":reservation.sourceSha,"Target-Branch-SHA":reservation.targetBranchSha,"Checkpoint-SHA":checkpoint.expectedCheckpointSha};
 for(const [name,value] of Object.entries(expected))if(commitTrailer(message,name)!==value)throw new Error("checkpoint commit trailer mismatch: "+name);
 if(!commitTrailer(message,"Execution-Id")||!commitTrailer(message,"Event-Id")||!/^\d+$/.test(commitTrailer(message,"Run-Id"))||
    !Number.isFinite(Date.parse(occurredAt))||new Date(occurredAt).toISOString()!==occurredAt||
    new Date(commit.commit?.committer?.date||"").toISOString()!==occurredAt)
  throw new Error("checkpoint commit source-event provenance or committer timestamp is invalid.");
 if(commit.commit?.committer?.name!=="Wallet Governance"||commit.commit?.committer?.email!=="wallet-governance@users.noreply.github.com")
  throw new Error("checkpoint commit was not created by the isolated Wallet Governance writer.");
 if(!Array.isArray(commit.files)||!commit.files.length||commit.files.some(file=>file.previous_filename||!reservation.writeSet.includes(file.filename)))
  throw new Error("checkpoint commit contains a rename or changed path outside the reserved write set.");
 return true;
}
async function run({github,core,context,inputs}) {
 const owner=context.repo.owner, repo=context.repo.repo;
 if(context.ref!=="refs/heads/main"||context.actor!==owner) throw new Error("durable reservation authority accepts only owner-triggered calls from trusted main.");
 const operation=inputs.operation, ref=authority.DEFAULT_STATE_REF;
 let result;
 if(operation==="acquire") result=await authority.acquireReservation(github,owner,repo,ref,parseJson(inputs.request_json,"request_json"),parseJson(inputs.checkpoint_json,"checkpoint_json"));
 else if(operation==="resume") {
  const checkpoint=parseJson(inputs.checkpoint_json,"checkpoint_json"),state=await authority.readRegistry(github,owner,repo,authority.stateRefName(ref));
  const current=state?.registry.reservations.find(item=>item.reservationId===inputs.reservation_id);
  if(!current||current.fencingToken!==Number(inputs.fencing_token))throw new Error("checkpoint advancement requires the exact active reservation and fencing token.");
  await verifyCheckpointCommit({github,owner,repo,reservation:current,checkpoint});
  const alreadyAdvanced=current.checkpoint.checkpointSha===checkpoint.checkpointSha;
  result=alreadyAdvanced?{resumed:true,alreadyAdvanced:true,reservation:current}:await authority.resumeReservation(github,owner,repo,ref,inputs.reservation_id,Number(inputs.fencing_token),checkpoint);
  const {data:confirmed}=await github.rest.git.getRef({owner,repo,ref:"heads/"+current.branch.slice("refs/heads/".length)});
  if(confirmed.object?.sha!==checkpoint.checkpointSha)throw new Error("task branch moved during checkpoint advancement; reservation state requires reconciliation.");
}
 else if(operation==="transfer") result=await authority.transferReservation(github,owner,repo,ref,inputs.reservation_id,Number(inputs.fencing_token),inputs.new_owner_id,{ownerAuthorized:true,expectedCheckpointSha:inputs.expected_checkpoint_sha});
 else if(operation==="release") result=await authority.releaseReservation(github,owner,repo,ref,inputs.reservation_id,Number(inputs.fencing_token),inputs.disposition,{ownerAuthorized:true,expectedCheckpointSha:inputs.expected_checkpoint_sha});
 else throw new Error("unsupported durable reservation operation.");
 if(result.acquired===false) core.setFailed("reservation acquisition rejected: "+(result.reason||"unknown fail-closed reason"));
 const item=result.reservation||result.released||null;
 core.setOutput("acquired",result.acquired===true?"true":"false");
 core.setOutput("resumed",result.resumed===true?"true":"false");
 core.setOutput("transferred",result.transferred===true?"true":"false");
 core.setOutput("released",result.released?"true":"false");
 core.setOutput("reservation_id",item?.reservationId||"");
 core.setOutput("fencing_token",item?.fencingToken?String(item.fencingToken):"");
 core.setOutput("checkpoint_sha",item?.checkpoint?.checkpointSha||"");
 core.setOutput("head_sha",result.headSha||"");
 core.setOutput("reason",result.reason||"");
 core.info(JSON.stringify({operation,acquired:result.acquired,resumed:result.resumed,transferred:result.transferred,released:result.released,reservationId:item?.reservationId,fencingToken:item?.fencingToken,headSha:result.headSha}));
 return result;
}
module.exports={parseJson,verifyCheckpointCommit,run};
