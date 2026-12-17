"use strict";

const reservation = require("./agent-reservation-registry");
const STATE_PATH = "registry.json";
const DEFAULT_STATE_REF = "agent-reservations";
const MAX_CAS_RETRIES = 5;
const NON_FAST_FORWARD_MESSAGES = new Set(["reference cannot be updated", "update is not a fast forward"]);

function stateRefName(value) {
  const ref = value || DEFAULT_STATE_REF;
  if (ref !== DEFAULT_STATE_REF && !/^agent-reservations-test-[1-9][0-9]*$/.test(ref)) {
    throw new Error("reservation authority is restricted to agent-reservations or a numeric test ref.");
  }
  return ref;
}
function isNotFound(error) { return error && error.status === 404; }
function isNonFastForward(error) {
  return error && error.status === 422 && NON_FAST_FORWARD_MESSAGES.has(String(error.message || "").trim().toLowerCase());
}
async function readRegistry(github, owner, repo, refName) {
  let ref;
  try { ref = await github.rest.git.getRef({ owner, repo, ref: "heads/" + refName }); }
  catch (error) { if (isNotFound(error)) return null; throw error; }
  const headSha = ref.data.object.sha;
  const commit = await github.rest.git.getCommit({ owner, repo, commit_sha: headSha });
  const tree = await github.rest.git.getTree({ owner, repo, tree_sha: commit.data.tree.sha, recursive: "true" });
  if (tree.data.truncated || tree.data.tree.length !== 1 || tree.data.tree[0].path !== STATE_PATH || tree.data.tree[0].type !== "blob") {
    throw new Error("reservation state ref must contain exactly registry.json.");
  }
  const file = await github.rest.repos.getContent({ owner, repo, path: STATE_PATH, ref: headSha });
  if (Array.isArray(file.data) || file.data.type !== "file" || file.data.encoding !== "base64") throw new Error("reservation registry must be a base64 file.");
  let data;
  try { data = JSON.parse(Buffer.from(file.data.content, "base64").toString("utf8")); }
  catch { throw new Error("reservation registry JSON is malformed."); }
  reservation.validateRegistry(data);
  return { headSha, treeSha: commit.data.tree.sha, registry: data };
}
async function initializeRegistry(github, owner, repo, refName, now) {
  const data = reservation.createEmptyRegistry(now);
  const blob = await github.rest.git.createBlob({ owner, repo, content: JSON.stringify(data) + "\n", encoding: "utf-8" });
  const tree = await github.rest.git.createTree({ owner, repo, tree: [{ path: STATE_PATH, mode: "100644", type: "blob", sha: blob.data.sha }] });
  const commit = await github.rest.git.createCommit({ owner, repo, message: "Initialize durable task reservation registry", tree: tree.data.sha, parents: [] });
  try { await github.rest.git.createRef({ owner, repo, ref: "refs/heads/" + refName, sha: commit.data.sha }); return true; }
  catch (error) { if (error.status !== 422) throw error; if (await readRegistry(github, owner, repo, refName)) return false; throw error; }
}
async function commitRegistry(github, owner, repo, refName, current, data, message) {
  reservation.validateRegistry(data);
  const blob = await github.rest.git.createBlob({ owner, repo, content: JSON.stringify(data) + "\n", encoding: "utf-8" });
  const tree = await github.rest.git.createTree({ owner, repo, base_tree: current.treeSha, tree: [{ path: STATE_PATH, mode: "100644", type: "blob", sha: blob.data.sha }] });
  const commit = await github.rest.git.createCommit({ owner, repo, message, tree: tree.data.sha, parents: [current.headSha] });
  await github.rest.git.updateRef({ owner, repo, ref: "heads/" + refName, sha: commit.data.sha, force: false });
  return commit.data.sha;
}
async function mutateRegistry(github, owner, repo, refName, transform, options = {}) {
  for (let attempt=1; attempt <= (options.maxRetries ?? MAX_CAS_RETRIES); attempt++) {
    const now = options.now || new Date().toISOString();
    const current = await readRegistry(github, owner, repo, refName);
    if (!current) { await initializeRegistry(github, owner, repo, refName, now); continue; }
    const outcome = await transform(current.registry, now);
    if (!outcome.changed) return { ...outcome, headSha: current.headSha, attempts: attempt };
    try {
      const headSha = await commitRegistry(github, owner, repo, refName, current, outcome.registry, options.message || "Update durable task reservations");
      return { ...outcome, headSha, attempts: attempt };
    } catch (error) { if (isNonFastForward(error)) continue; throw error; }
  }
  throw new Error("reservation registry CAS retry budget exhausted; no stale commit was applied.");
}
async function acquireReservation(github, owner, repo, refName, request, checkpoint, options = {}) {
  const normalized = reservation.normalizeRequest(request);
  return mutateRegistry(github,owner,repo,stateRefName(refName),(registry,now)=>{
    try { const result=reservation.acquire(registry,normalized,{now,checkpoint}); return {changed:!result.resumed,registry:result.registry,acquired:true,resumed:result.resumed,reservation:result.reservation}; }
    catch(error) { if(error instanceof reservation.ReservationConflictError) return {changed:false,registry,acquired:false,reason:error.code,detail:error.message,conflicts:error.conflicts}; throw error; }
  },{...options,message:"Acquire durable task reservation"});
}
async function resumeReservation(github, owner, repo, refName, id, token, checkpoint, options = {}) {
  return mutateRegistry(github,owner,repo,stateRefName(refName),(registry,now)=>{
    const result=reservation.resume(registry,id,token,checkpoint,{now}); return {changed:true,registry:result.registry,resumed:true,reservation:result.reservation};
  },{...options,message:"Advance verified task checkpoint"});
}
async function transferReservation(github, owner, repo, refName, id, token, newOwnerId, authorization, options = {}) {
  return mutateRegistry(github,owner,repo,stateRefName(refName),(registry,now)=>{
    const result=reservation.transfer(registry,id,token,newOwnerId,authorization,{now}); return {changed:true,registry:result.registry,transferred:true,reservation:result.reservation};
  },{...options,message:"Transfer durable task reservation"});
}
async function releaseReservation(github, owner, repo, refName, id, token, disposition, authorization, options = {}) {
  return mutateRegistry(github,owner,repo,stateRefName(refName),(registry,now)=>{
    const result=reservation.release(registry,id,token,disposition,authorization,{now}); return {changed:true,registry:result.registry,released:true,reservation:result.released};
  },{...options,message:"Release durable task reservation"});
}
module.exports={STATE_PATH,DEFAULT_STATE_REF,MAX_CAS_RETRIES,stateRefName,isNotFound,isNonFastForward,readRegistry,initializeRegistry,commitRegistry,mutateRegistry,acquireReservation,resumeReservation,transferReservation,releaseReservation};
