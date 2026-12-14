"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const MARKER="<!-- agent-workspace:dispatch:v1 -->",AUTHOR_MARKER="<!-- authored-by:assistant -->",SHA=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i,ID=/^[a-z0-9][a-z0-9._-]{0,63}$/,TASK=/^[a-z][a-z0-9-]{0,63}$/;
const ROOT_FILES=new Set(["index.html","manifest.json","service-worker.js","README.md","package.json","package-lock.json","agent-repo.json"]);
const ROOT_DIRS=new Set(["css","design","docs","icons","js","scripts","src","tests","types","schemas"]);
const FORBIDDEN=new Set(["AGENTS.md","CORE_RULES.md","AGENTS.index.json"]);
const GENERATED_FILES=new Set(["service-worker.js","js/domain.js","js/storage.js","js/view.js","js/movement-form.js","js/ui-controller.js","js/reconciliation-controller.js","js/transaction-controller.js"]);
function validateFilePath(v,options={}) {
 if(typeof v!=="string"||!v||v.length>240||v.startsWith("/")||v.includes("\\")||v.includes("\0"))throw Error("file path must be a short relative POSIX path.");
 const p=v.split("/");
 if(p.some(x=>!x||x==="."||x===".."))throw Error("file path contains traversal or empty segments.");
 if(p.some(x=>[".git",".github","node_modules","artifacts","test-results","playwright-report"].includes(x)||x.startsWith(".env")||x.toLowerCase()==="secrets"))throw Error("file path targets a protected or generated directory.");
 if(p.some(x=>FORBIDDEN.has(x)))throw Error("file path targets a protected governance contract.");
 if(!options.allowGenerated&&GENERATED_FILES.has(v))throw Error("file path targets generated output; declare it as a registered task output instead.");
 if(p.length===1?!ROOT_FILES.has(p[0]):!ROOT_DIRS.has(p[0]))throw Error("file path is outside the source allowlist.");
 return v;
}
function parseIssueBody(body){
 if(typeof body!=="string"||Buffer.byteLength(body,"utf8")>65536)throw Error("dispatch issue body is missing or exceeds 64 KiB.");
 let source=body.trimStart();
 if(source.startsWith(AUTHOR_MARKER))source=source.slice(AUTHOR_MARKER.length).trimStart();
 if(!source.startsWith(MARKER))throw Error("dispatch issue must begin with the v1 marker, after the agent provenance marker when present.");
 const m=source.match(new RegExp("^"+MARKER+"\\s*\\x60{3}json\\s*([\\s\\S]*?)\\x60{3}"));
 if(!m)throw Error("dispatch issue must contain a fenced JSON request immediately after its marker.");
 return JSON.parse(m[1]);
}
function validateRequest(v,tasks){
 if(!v||typeof v!=="object"||Array.isArray(v))throw Error("request must be a JSON object.");
 const allowed=["schemaVersion","requestId","taskId","executionProfile","commitSha","files"];
 if(Object.keys(v).some(k=>!allowed.includes(k)))throw Error("request contains an unknown field.");
 if(v.schemaVersion!==1)throw Error("schemaVersion must equal 1.");
 if(typeof v.requestId!=="string"||!ID.test(v.requestId))throw Error("requestId has an invalid format.");
 if(typeof v.taskId!=="string"||!TASK.test(v.taskId)||!tasks.tasks||!Object.hasOwn(tasks.tasks,v.taskId))throw Error("taskId is not registered.");
 if(v.executionProfile!=="github-hosted-ephemeral")throw Error("unsupported execution profile.");
 if(typeof v.commitSha!=="string"||!SHA.test(v.commitSha))throw Error("commitSha must be an exact 40- or 64-character GitHub SHA.");
 const files=v.files===undefined?[]:v.files;
 if(!Array.isArray(files)||files.length>20)throw Error("files must contain at most 20 operations.");
 const seen=new Set();let total=0;
 const normalized=files.map((f,i)=>{
  if(!f||typeof f!=="object"||Array.isArray(f))throw Error("files["+i+"] must be an object.");
  const keys=f.operation==="delete"?["operation","path"]:["operation","path","content"];
  if((f.operation!=="write"&&f.operation!=="delete")||Object.keys(f).length!==keys.length||Object.keys(f).some(k=>!keys.includes(k)))throw Error("files["+i+"] has invalid fields.");
  const filePath=validateFilePath(f.path);if(seen.has(filePath))throw Error("duplicate file path: "+filePath);seen.add(filePath);
  if(f.operation==="delete")return {operation:"delete",path:filePath};
  if(typeof f.content!=="string"||f.content.includes("\0"))throw Error("write content must be UTF-8 text.");
  const size=Buffer.byteLength(f.content,"utf8");if(size>48*1024)throw Error("file content exceeds 48 KiB.");
  total+=size;if(total>192*1024)throw Error("combined file content exceeds 192 KiB.");
  return {operation:"write",path:filePath,content:f.content};
 });
 return {schemaVersion:1,requestId:v.requestId,taskId:v.taskId,executionProfile:v.executionProfile,commitSha:v.commitSha.toLowerCase(),files:normalized};
}
function writeJson(file,v){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(v,null,2)+"\n");}
function assertAuthorizedActor(actor,owner){if(typeof actor!=="string"||typeof owner!=="string"||!actor||!owner||actor.toLowerCase()!==owner.toLowerCase())throw Error("workspace dispatch is restricted to the repository owner.");}
function outputs(v){if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,Object.entries(v).map(([k,x])=>k+"="+String(x).replace(/[\r\n]/g," ")).join("\n")+"\n");}
function main(env=process.env){
 const out=env.AGENT_WORKSPACE_OUTPUT,input=env.AGENT_WORKSPACE_INPUT;if(!out||!input)throw Error("workspace input/output paths are required.");
 fs.mkdirSync(out,{recursive:true});fs.mkdirSync(input,{recursive:true});const started=new Date().toISOString();
 try{
  let raw;
  if(env.GITHUB_EVENT_NAME==="issues"){
   assertAuthorizedActor(env.ISSUE_USER,env.REPOSITORY_OWNER);
   if(!String(env.ISSUE_TITLE||"").startsWith("[AGENT WORKSPACE]"))throw Error("dispatch issue title must begin with [AGENT WORKSPACE].");
   raw=parseIssueBody(env.ISSUE_BODY||"");
  }else if(env.GITHUB_EVENT_NAME==="workflow_dispatch"){
   assertAuthorizedActor(env.DISPATCH_ACTOR,env.REPOSITORY_OWNER);
   raw=env.REQUEST_JSON?JSON.parse(env.REQUEST_JSON):{schemaVersion:1,requestId:"run-"+(env.GITHUB_RUN_ID||"manual"),taskId:env.TASK_ID,executionProfile:env.EXECUTION_PROFILE,commitSha:env.COMMIT_SHA,files:[]};
  }else throw Error("unsupported dispatch event.");
  const tasks=JSON.parse(fs.readFileSync(path.join(__dirname,"tasks.json"),"utf8")),r=validateRequest(raw,tasks);
  writeJson(path.join(input,"request.json"),r);
  writeJson(path.join(out,"request.json"),{schemaVersion:1,status:"accepted",requestId:r.requestId,taskId:r.taskId,executionProfile:r.executionProfile,commitSha:r.commitSha,files:r.files.map(f=>({operation:f.operation,path:f.path,sha256:f.operation==="write"?crypto.createHash("sha256").update(f.content).digest("hex"):null}))});
  writeJson(path.join(out,"result.json"),{schemaVersion:1,status:"not_started",requestId:r.requestId,taskId:r.taskId,executionProfile:r.executionProfile,requestedCommitSha:r.commitSha,checkedOutCommitSha:null,controllerCommitSha:env.CONTROLLER_SHA||null,runner:{os:env.RUNNER_OS||process.platform,nodeVersion:process.version},commands:[],changedPaths:[],patchFile:null,artifacts:[],errors:[],startedAt:started,finishedAt:null,durationMs:0,limitations:["Hosted runner is ephemeral; only declared artifacts persist."]});
  outputs({valid:"true",commit_sha:r.commitSha,task_id:r.taskId,requires_chromium:tasks.tasks[r.taskId].requiresChromium?"true":"false"});
 }catch(e){
  const msg=String(e.message||e).slice(0,1000);
  writeJson(path.join(out,"request.json"),{schemaVersion:1,status:"rejected",issueNumber:env.ISSUE_NUMBER||null,error:msg});
  writeJson(path.join(out,"result.json"),{schemaVersion:1,status:"rejected",requestId:null,taskId:null,executionProfile:null,requestedCommitSha:null,checkedOutCommitSha:null,controllerCommitSha:env.CONTROLLER_SHA||null,runner:{os:env.RUNNER_OS||process.platform,nodeVersion:process.version},commands:[],changedPaths:[],patchFile:null,artifacts:[],errors:[msg],startedAt:started,finishedAt:new Date().toISOString(),durationMs:0,limitations:["Request rejected before repository checkout."]});
  outputs({valid:"false"});
 }
}
if(require.main===module){try{main();}catch(e){process.stderr.write(String(e.message||e)+"\n");process.exitCode=1;}}
module.exports={MARKER,validateFilePath,parseIssueBody,validateRequest,assertAuthorizedActor,main};
