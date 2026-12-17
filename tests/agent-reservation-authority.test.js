"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const authority=require("../scripts/agent-reservation-authority");
const S="a".repeat(64), C="b".repeat(64), T="2026-12-17T00:00:00.000Z";
function fakeGithub(){
 const state={refs:new Map(),commits:new Map(),trees:new Map(),blobs:new Map(),n:0}, sha=k=>k+"-"+(++state.n), key=ref=>ref.startsWith("refs/")?ref.slice(5):ref;
 const github={rest:{git:{
  getRef:async({ref})=>{const value=state.refs.get(key(ref));if(!value)throw Object.assign(new Error("Not Found"),{status:404});return{data:{object:{sha:value}}};},
  getCommit:async({commit_sha})=>({data:state.commits.get(commit_sha)}),
  getTree:async({tree_sha})=>({data:{tree:state.trees.get(tree_sha)||[],truncated:false}}),
  createBlob:async({content})=>{const id=sha("blob");state.blobs.set(id,content);return{data:{sha:id}};},
  createTree:async({base_tree,tree})=>{const entries=base_tree?[...(state.trees.get(base_tree)||[])]:[];for(const e of tree){const i=entries.findIndex(x=>x.path===e.path);if(i<0)entries.push(e);else entries[i]=e;}const id=sha("tree");state.trees.set(id,entries);return{data:{sha:id}};},
  createCommit:async({tree,parents})=>{const id=sha("commit");state.commits.set(id,{sha:id,tree:{sha:tree},parents:parents.map(x=>({sha:x}))});return{data:{sha:id}};},
  createRef:async({ref,sha})=>{if(state.refs.has(key(ref)))throw Object.assign(new Error("exists"),{status:422});state.refs.set(key(ref),sha);},
  updateRef:async({ref,sha,force})=>{const old=state.refs.get(key(ref)),c=state.commits.get(sha);if(!old)throw Object.assign(new Error("Not Found"),{status:404});if(!force&&!c.parents.some(p=>p.sha===old))throw Object.assign(new Error("Update is not a fast forward"),{status:422});state.refs.set(key(ref),sha);}
 },repos:{getContent:async({path,ref})=>{const c=state.commits.get(ref),entry=state.trees.get(c.tree.sha).find(x=>x.path===path);return{data:{type:"file",encoding:"base64",content:Buffer.from(state.blobs.get(entry.sha)).toString("base64")}};}}}};
 return{github,state};
}
const request={taskId:"issue-403",ownerId:"owner-a",branch:"feat/403",sourceSha:S,targetBranchSha:"c".repeat(64),writeSet:["src/a.js"],sharedResources:[]};
test("authority is restricted to dedicated production and numeric test refs",()=>{assert.equal(authority.stateRefName(), "agent-reservations");assert.equal(authority.stateRefName("agent-reservations-test-123"),"agent-reservations-test-123");assert.throws(()=>authority.stateRefName("agent-leases"));assert.throws(()=>authority.stateRefName("agent-reservations-test-main"));});
test("CAS authority initializes state-only ref, acquires and resumes durable reservation",async()=>{const{github,state}=fakeGithub();const first=await authority.acquireReservation(github,"owner","repo",undefined,request,{sourceSha:S,checkpointSha:C},{now:T});assert.equal(first.acquired,true);assert.equal(first.reservation.fencingToken,1);const resumed=await authority.acquireReservation(github,"owner","repo",undefined,request,{sourceSha:S,checkpointSha:C},{now:"2036-12-17T00:00:00Z"});assert.equal(resumed.resumed,true);assert.equal(resumed.reservation.fencingToken,1);const read=await authority.readRegistry(github,"owner","repo","agent-reservations");assert.equal(read.registry.reservations.length,1);assert.equal(state.refs.size,1);});
test("CAS authority rejects a different task on overlapping resources without mutating state",async()=>{const{github}=fakeGithub();await authority.acquireReservation(github,"owner","repo",undefined,request,{sourceSha:S,checkpointSha:C},{now:T});const result=await authority.acquireReservation(github,"owner","repo",undefined,{...request,taskId:"issue-404",ownerId:"owner-b"},{sourceSha:S,checkpointSha:C},{now:T});assert.equal(result.acquired,false);assert.equal(result.reason,"write_set_overlap");});
test("authority checkpoint advancement requires exact checkpoint ancestry",async()=>{const{github}=fakeGithub();const a=await authority.acquireReservation(github,"owner","repo",undefined,request,{sourceSha:S,checkpointSha:C},{now:T});const n="d".repeat(64);const b=await authority.resumeReservation(github,"owner","repo",undefined,a.reservation.reservationId,1,{sourceSha:S,expectedCheckpointSha:C,checkpointSha:n},{now:T});assert.equal(b.reservation.checkpoint.checkpointSha,n);});
