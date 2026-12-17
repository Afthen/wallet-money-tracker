"use strict";
const {metadataFromIssue}=require("../validate-agent-task-graph");
const {normalizeRequest,pathsOverlap}=require("../agent-reservation-registry");
function reservationRequest(normalized,taskMetadata,issueNumber,env,taskDefinition={},targetBranchSha){
 const taskId=env.GITHUB_EVENT_NAME==="issues"?"issue-"+String(issueNumber):normalized.taskId;
 const ownerId=typeof env.REPOSITORY_OWNER==="string"?env.REPOSITORY_OWNER.toLowerCase():"";
 if(!ownerId)throw new Error("durable reservation requires the trusted repository owner.");
 const branch=taskMetadata?.checkpoint?.branch||env.GITHUB_REF_NAME||"main";
 const writeSet=[...new Set([...(taskMetadata?.writeSet||normalized.files.map(file=>file.path)),...(taskDefinition.outputPaths||[])])].sort();
 const sharedResources=[...new Set([...(taskMetadata?.sharedResources||[]),...(taskDefinition.sharedResources||[])])].sort();
 const requested=[...new Set([...normalized.files.map(file=>file.path),...(taskDefinition.outputPaths||[])])];
 for(const file of requested)if(!writeSet.some(path=>pathsOverlap(file,path)))throw new Error("workspace request path is outside the task's declared reservation writeSet: "+file);
 if(!writeSet.length&&!sharedResources.length)return{requiresReservation:false,request:null,checkpoint:null};
 const sourceSha=normalized.sourceSha||normalized.commitSha,checkpointSha=normalized.commitSha;
 if(taskMetadata?.checkpoint?.base&&taskMetadata.checkpoint.base.toLowerCase()!==sourceSha.toLowerCase())throw new Error("immutable task source SHA differs from the normalized workspace request.");
 if(!targetBranchSha||!checkpointSha)throw new Error("write tasks require the immutable target branch SHA and current checkpoint SHA captured before reservation acquisition.");
 const request=normalizeRequest({taskId,ownerId,branch,sourceSha,targetBranchSha,writeSet,sharedResources});
 return{requiresReservation:true,request,checkpoint:{sourceSha,checkpointSha},sourceSha,targetBranchSha,checkpointSha,taskId,writeSet,sharedResources};
}
function fromIssue(issue,normalized,env,tasks,targetBranchSha){
 const metadata=metadataFromIssue(issue),definition=tasks.tasks[normalized.taskId];
 return reservationRequest(normalized,metadata,issue.number,env,definition,targetBranchSha);
}
module.exports={reservationRequest,fromIssue};
