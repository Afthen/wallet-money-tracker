"use strict";
const workspaceRequest=require("./request");
const { metadataFromIssue }=require("../validate-agent-task-graph");
const { normalizeRequest, pathsOverlap }=require("../agent-reservation-registry");

function reservationRequest(normalized, taskMetadata, issueNumber, env, taskDefinition={}, targetBranchSha) {
 const taskId=env.GITHUB_EVENT_NAME==="issues" ? "issue-"+String(issueNumber) : normalized.taskId;
 const ownerId=typeof env.REPOSITORY_OWNER==="string" ? env.REPOSITORY_OWNER.toLowerCase() : "";
 if(typeof ownerId!=="string"||!ownerId.trim()) throw new Error("durable reservation requires the trusted repository owner.");
 const branch=taskMetadata?.checkpoint?.branch||env.GITHUB_REF_NAME||"main";
 const writeSet=taskMetadata&&Object.hasOwn(taskMetadata,"writeSet")
  ? [...new Set([...taskMetadata.writeSet,...(taskDefinition.outputPaths||[])])]
  : [...new Set([...normalized.files.map(file=>file.path),...(taskDefinition.outputPaths||[])])];
 const sharedResources=[...new Set([...(taskMetadata?.sharedResources||[]),...(taskDefinition.sharedResources||[])])];
 const requested=[...new Set([...normalized.files.map(file=>file.path),...(taskDefinition.outputPaths||[])])];
 for(const file of requested) if(!writeSet.some(path=>pathsOverlap(file,path))) throw new Error("workspace request path is outside the task's declared reservation writeSet: "+file);
 if(!writeSet.length&&!sharedResources.length) return {requiresReservation:false,request:null,checkpoint:null};
 const request=normalizeRequest({taskId,ownerId,branch,sourceSha:normalized.commitSha,targetBranchSha,writeSet,sharedResources});
 return {requiresReservation:true,request,checkpoint:{sourceSha:normalized.commitSha,checkpointSha:normalized.commitSha}};
}
function fromIssue(issue, normalized, env, tasks, targetBranchSha) {
 const metadata=metadataFromIssue(issue), definition=tasks.tasks[normalized.taskId];
 return reservationRequest(normalized,metadata,issue.number,env,definition,targetBranchSha);
}
module.exports={reservationRequest,fromIssue};
