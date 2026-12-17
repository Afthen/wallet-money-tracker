"use strict";
const authority=require("./agent-reservation-authority");
function parseJson(value,label) {
 if(typeof value!=="string"||!value.trim()) throw new Error(label+" is required.");
 try { return JSON.parse(value); } catch { throw new Error(label+" must be valid JSON."); }
}
async function run({github,core,context,inputs}) {
 const owner=context.repo.owner, repo=context.repo.repo;
 if(context.ref!=="refs/heads/main"||context.actor!==owner) throw new Error("durable reservation authority accepts only owner-triggered calls from trusted main.");
 const operation=inputs.operation, ref=authority.DEFAULT_STATE_REF;
 let result;
 if(operation==="acquire") result=await authority.acquireReservation(github,owner,repo,ref,parseJson(inputs.request_json,"request_json"),parseJson(inputs.checkpoint_json,"checkpoint_json"));
 else if(operation==="resume") result=await authority.resumeReservation(github,owner,repo,ref,inputs.reservation_id,Number(inputs.fencing_token),parseJson(inputs.checkpoint_json,"checkpoint_json"));
 else if(operation==="transfer") result=await authority.transferReservation(github,owner,repo,ref,inputs.reservation_id,Number(inputs.fencing_token),inputs.new_owner_id,{ownerAuthorized:true,expectedCheckpointSha:inputs.expected_checkpoint_sha});
 else if(operation==="release") result=await authority.releaseReservation(github,owner,repo,ref,inputs.reservation_id,Number(inputs.fencing_token),inputs.disposition,{ownerAuthorized:true,expectedCheckpointSha:inputs.expected_checkpoint_sha});
 else throw new Error("unsupported durable reservation operation.");
 if(result.acquired===false) core.setFailed("reservation acquisition rejected: "+(result.reason||"unknown fail-closed reason"));
 const item=result.reservation||result.released||null;
 core.setOutput("acquired",result.acquired===true?"true":"false");
 core.setOutput("resumed",result.resumed===true?"true":"false");
 core.setOutput("transferred",result.transferred===true?"true":"false");
 core.setOutput("released",result.released===true?"true":"false");
 core.setOutput("reservation_id",item?.reservationId||"");
 core.setOutput("fencing_token",item?.fencingToken?String(item.fencingToken):"");
 core.setOutput("checkpoint_sha",item?.checkpoint?.checkpointSha||"");
 core.setOutput("head_sha",result.headSha||"");
 core.setOutput("reason",result.reason||"");
 core.info(JSON.stringify({operation,acquired:result.acquired,resumed:result.resumed,transferred:result.transferred,released:result.released,reservationId:item?.reservationId,fencingToken:item?.fencingToken,headSha:result.headSha}));
 return result;
}
module.exports={parseJson,run};
