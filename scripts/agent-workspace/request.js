"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const {createEventMetadata,validateEventMetadata}=require("../agent-event-metadata");
const {metadataFromIssue,pathsOverlap}=require("../validate-agent-task-graph");
const {extractLeadingFencedCode,isValidIdentifier,isTaskProfileId,isHexSha,isSha256Digest,hasControlCharacters}=require("../structured-text");
const MARKER="<!-- agent-workspace:dispatch:v1 -->",AUTHOR_MARKER="<!-- authored-by:assistant -->";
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
const UI_RUNTIME_PATHS=new Set([
 "src/app.ts","src/view.ts","src/movement-form.ts","src/ui-controller.ts",
 "src/reconciliation-controller.ts","src/partition-management-controller.ts",
 "src/history-navigation-controller.ts","src/ledger-query-controller.ts",
 "src/transaction-controller.ts"
]);
function isUiRuntimePath(filePath){
 return filePath==="index.html"||filePath==="manifest.json"||
  filePath==="package.json"||filePath==="package-lock.json"||
  filePath.startsWith("css/")||filePath.startsWith("icons/")||
  filePath.startsWith("js/")||filePath.startsWith("scripts/ui-quality/")||
  UI_RUNTIME_PATHS.has(filePath);
}
function isApplicationPath(filePath){
 return isUiRuntimePath(filePath)||filePath.startsWith("src/")||filePath==="service-worker.js";
}
function isDocumentationPath(filePath){
 return filePath==="README.md"||filePath.startsWith("docs/")||filePath.startsWith("design/");
}
function requiredTaskProfile(paths){
 if(!Array.isArray(paths)||paths.length===0)return null;
 if(paths.some(isUiRuntimePath))return "full-ui-verification";
 if(paths.some(isApplicationPath))return "full-verification";
 if(paths.every(isDocumentationPath))return "docs-checks";
 return "repository-checks";
}
function assertSufficientTaskProfile(taskId,paths){
 const required=requiredTaskProfile(paths);
 if(!required)return null;
 const allowed={
  "docs-checks":new Set(["docs-checks","repository-checks","full-verification","full-ui-verification"]),
  "repository-checks":new Set(["repository-checks","full-verification","full-ui-verification"]),
  "full-verification":new Set(["full-verification","full-ui-verification"]),
  "full-ui-verification":new Set(["full-ui-verification"])
 };
 if(!allowed[required].has(taskId))throw Error("changed paths require taskId "+required+" or a stronger profile; received "+taskId+".");
 return required;
}
function extractIssueRequestText(body){
 if(typeof body!=="string"||Buffer.byteLength(body,"utf8")>65536)throw Error("dispatch issue body is missing or exceeds 64 KiB.");
 let source=body.trimStart();
 if(source.startsWith(AUTHOR_MARKER))source=source.slice(AUTHOR_MARKER.length).trimStart();
 if(!source.startsWith(MARKER))throw Error("dispatch issue must begin with the v1 marker, after the agent provenance marker when present.");
 const envelope=source.slice(MARKER.length);
 const fenced=extractLeadingFencedCode(envelope,"json");
 if(!fenced.ok)throw Error("dispatch issue must contain one isolated fenced JSON request immediately after its marker.");
 return fenced.content;
}
function parseIssueBody(body){return JSON.parse(extractIssueRequestText(body));}
function normalizeExecution(value,taskId,env=process.env){
 const input=value===undefined?{}:value;
 if(!input||typeof input!=="object"||Array.isArray(input))throw Error("execution must be an object.");
 if(Object.hasOwn(input,"agentId"))throw Error("agentId is not part of the event contract.");
 const generated=["taskId","executionId","eventId","occurredAt","runId"];
 if(generated.some(k=>Object.hasOwn(input,k)))throw Error("task/execution/event IDs, event time, and runId are generated by the controller.");
 const allowed=["iteration","maxIterations","parentExecutionId","parentCheckpointSha256","timeBudgetSeconds","outputBudgetBytes","fileBudget"];
 if(Object.keys(input).some(k=>!allowed.includes(k)))throw Error("execution contains an unknown field.");
 const execution={
  ...createEventMetadata(env,taskId),
  iteration:input.iteration===undefined?1:input.iteration,
  maxIterations:input.maxIterations===undefined?5:input.maxIterations,
  parentExecutionId:input.parentExecutionId===undefined?null:input.parentExecutionId,
  parentCheckpointSha256:input.parentCheckpointSha256===undefined?null:input.parentCheckpointSha256,
  timeBudgetSeconds:input.timeBudgetSeconds===undefined?1800:input.timeBudgetSeconds,
  outputBudgetBytes:input.outputBudgetBytes===undefined?5*1024*1024:input.outputBudgetBytes,
  fileBudget:input.fileBudget===undefined?20:input.fileBudget
 };
 validateEventMetadata(execution);
 for(const key of ["taskId","executionId","eventId"]){if(!isValidIdentifier(execution[key]))throw Error("execution."+key+" has an invalid format.");}
 if(execution.runId!==null&&(typeof execution.runId!=="string"||!isValidIdentifier(execution.runId)))throw Error("execution.runId has an invalid format.");
 if(new Set([execution.taskId,execution.executionId,execution.eventId]).size!==3)throw Error("task, execution, and event identifiers must be distinct.");
 if(execution.parentExecutionId!==null&&(typeof execution.parentExecutionId!=="string"||!isValidIdentifier(execution.parentExecutionId)))throw Error("execution.parentExecutionId has an invalid format.");
 if(execution.parentExecutionId===execution.executionId)throw Error("an execution cannot be its own parent.");
 if(execution.parentCheckpointSha256!==null&&(typeof execution.parentCheckpointSha256!=="string"||!isSha256Digest(execution.parentCheckpointSha256)))throw Error("execution.parentCheckpointSha256 must be a SHA-256 digest.");
 if(!Number.isInteger(execution.iteration)||execution.iteration<1||execution.iteration>10)throw Error("execution.iteration must be an integer from 1 to 10.");
 if(!Number.isInteger(execution.maxIterations)||execution.maxIterations<1||execution.maxIterations>10||execution.iteration>execution.maxIterations)throw Error("execution.maxIterations must be 1..10 and include the current iteration.");
 if(execution.iteration===1&&(execution.parentExecutionId!==null||execution.parentCheckpointSha256!==null))throw Error("iteration 1 cannot declare a parent execution or checkpoint.");
 if(execution.iteration>1&&(execution.parentExecutionId===null||execution.parentCheckpointSha256===null))throw Error("iterations after the first must identify their parent execution and checkpoint digest.");
 if(!Number.isInteger(execution.timeBudgetSeconds)||execution.timeBudgetSeconds<1||execution.timeBudgetSeconds>18000)throw Error("execution.timeBudgetSeconds must be 1..18000.");
 if(!Number.isInteger(execution.outputBudgetBytes)||execution.outputBudgetBytes<1024||execution.outputBudgetBytes>10*1024*1024)throw Error("execution.outputBudgetBytes must be 1024..10485760.");
 if(!Number.isInteger(execution.fileBudget)||execution.fileBudget<1||execution.fileBudget>20)throw Error("execution.fileBudget must be 1..20.");
 return execution;
}
function canonicalJson(value) {
 if(Array.isArray(value))return "["+value.map(canonicalJson).join(",")+"]";
 if(value&&typeof value==="object")return "{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+canonicalJson(value[key])).join(",")+"}";
 return JSON.stringify(value);
}
function deriveRequestId(value,sourceSha) {
 const canonical=canonicalJson({payload:value,sourceSha:String(sourceSha).toLowerCase()});
 return "req-"+crypto.createHash("sha256").update(canonical,"utf8").digest("hex").slice(0,32);
}
function validateRequest(v,tasks,env=process.env){
 if(!v||typeof v!=="object"||Array.isArray(v))throw Error("request must be a JSON object.");
 const allowed=["schemaVersion","taskId","executionProfile","files","execution","retryReason"];
 if(Object.keys(v).some(k=>!allowed.includes(k)))throw Error("request contains an unknown field.");
 if(v.schemaVersion!==1)throw Error("schemaVersion must equal 1.");
 if(typeof v.taskId!=="string"||!isTaskProfileId(v.taskId)||!tasks.tasks||!Object.hasOwn(tasks.tasks,v.taskId))throw Error("taskId is not registered.");
 if(v.executionProfile!=="github-hosted-ephemeral")throw Error("unsupported execution profile.");
 if(v.retryReason!==undefined&&(typeof v.retryReason!=="string"||!v.retryReason.trim()||v.retryReason.length>256||hasControlCharacters(v.retryReason)))throw Error("retryReason must be non-empty bounded text without control characters.");
 const sourceSha=env.SOURCE_SHA||(env.GITHUB_EVENT_NAME==="issues"?env.GITHUB_SHA:(env.COMMIT_SHA||env.GITHUB_SHA));
 const commitSha=env.COMMIT_SHA||sourceSha;
 if(typeof sourceSha!=="string"||!isHexSha(sourceSha.toLowerCase()))throw Error("immutable source SHA must be derived from task metadata or the triggering GitHub event.");
 if(typeof commitSha!=="string"||!isHexSha(commitSha.toLowerCase()))throw Error("checkout commit SHA must be an exact task-branch checkpoint.");
 const requestId=deriveRequestId(v,sourceSha+":"+commitSha);
 const execution=normalizeExecution(v.execution,v.taskId,env);
 const files=v.files===undefined?[]:v.files;
 if(!Array.isArray(files)||files.length>execution.fileBudget)throw Error("files must not exceed the declared execution.fileBudget.");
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
 assertSufficientTaskProfile(v.taskId,normalized.map(file=>file.path));
 return {schemaVersion:1,requestId,taskId:v.taskId,executionProfile:v.executionProfile,sourceSha:sourceSha.toLowerCase(),commitSha:commitSha.toLowerCase(),execution,files:normalized,...(v.retryReason?{retryReason:v.retryReason}:{})};
}
function writeJson(file,v){fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(v,null,2)+"\n");}
function assertAuthorizedActor(actor,owner){if(typeof actor!=="string"||typeof owner!=="string"||!actor||!owner||actor.toLowerCase()!==owner.toLowerCase())throw Error("workspace dispatch is restricted to the repository owner.");}
function outputs(v){if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,Object.entries(v).map(([k,x])=>k+"="+String(x).split("\r").join(" ").split("\n").join(" ")).join("\n")+"\n");}
function dispatchPayload(body){
 return extractIssueRequestText(body);
}
function shouldExecuteIssueEdit(previousBody,currentBody){
 try{return dispatchPayload(previousBody)!==dispatchPayload(currentBody);}
 catch{return true;}
}
function validateWriteSet(requestedPaths, allowedPaths){
 if(!Array.isArray(requestedPaths)||!Array.isArray(allowedPaths))throw Error("requested and allowed write paths must be arrays.");
 for(const requested of requestedPaths){
  if(typeof requested!=="string"||!allowedPaths.some(allowed=>typeof allowed==="string"&&pathsOverlap(requested,allowed)))throw Error("requested path is outside the declared task write set: "+String(requested));
 }
 return true;
}
function main(env=process.env){
 const out=env.AGENT_WORKSPACE_OUTPUT,input=env.AGENT_WORKSPACE_INPUT;if(!out||!input)throw Error("workspace input/output paths are required.");
 fs.mkdirSync(out,{recursive:true});fs.mkdirSync(input,{recursive:true});const started=new Date().toISOString();const fallbackExecution=normalizeExecution(undefined,"rejected",env);
 try{
  let raw;
  if(env.GITHUB_EVENT_NAME==="issues"){
   assertAuthorizedActor(env.ISSUE_USER,env.REPOSITORY_OWNER);
   if(!String(env.ISSUE_TITLE||"").startsWith("[AGENT WORKSPACE]"))throw Error("dispatch issue title must begin with [AGENT WORKSPACE].");
   raw=parseIssueBody(env.ISSUE_BODY||"");
  }else if(env.GITHUB_EVENT_NAME==="workflow_dispatch"){
   assertAuthorizedActor(env.DISPATCH_ACTOR,env.REPOSITORY_OWNER);
   raw=env.REQUEST_JSON?JSON.parse(env.REQUEST_JSON):{schemaVersion:1,taskId:env.TASK_ID,executionProfile:env.EXECUTION_PROFILE,files:[]};
  }else throw Error("unsupported dispatch event.");
  const tasks=JSON.parse(fs.readFileSync(path.join(__dirname,"tasks.json"),"utf8"));
  const r=validateRequest(raw,tasks,env);
  if(env.GITHUB_EVENT_NAME==="issues"&&r.files.length){
   const metadata=metadataFromIssue({number:Number(env.ISSUE_NUMBER),body:env.ISSUE_BODY||""});
   if(!metadata)throw Error("issue file operations require DAG task metadata with a declared writeSet.");
   validateWriteSet(r.files.map(file=>file.path),[...(metadata.writeSet||[]),...(tasks.tasks[r.taskId].outputPaths||[])]);
  }
  writeJson(path.join(input,"request.json"),r);
  writeJson(path.join(out,"request.json"),{schemaVersion:1,status:"accepted",requestId:r.requestId,taskId:r.taskId,executionProfile:r.executionProfile,sourceSha:r.sourceSha,commitSha:r.commitSha,execution:r.execution,files:r.files.map(f=>({operation:f.operation,path:f.path,sha256:f.operation==="write"?crypto.createHash("sha256").update(f.content).digest("hex"):null}))});
  writeJson(path.join(out,"result.json"),{schemaVersion:1,status:"not_started",requestId:r.requestId,taskId:r.taskId,executionProfile:r.executionProfile,execution:r.execution,requestedCommitSha:r.commitSha,checkedOutCommitSha:null,controllerCommitSha:env.CONTROLLER_SHA||null,runner:{os:env.RUNNER_OS||process.platform,nodeVersion:process.version},commands:[],changedPaths:[],patchFile:null,artifacts:[],errors:[],startedAt:started,finishedAt:null,durationMs:0,limitations:["Hosted runner is ephemeral; only declared artifacts persist."]});
  outputs({valid:"true",commit_sha:r.commitSha,task_id:r.taskId,requires_chromium:tasks.tasks[r.taskId].requiresChromium?"true":"false"});
 }catch(e){
  const msg=String(e.message||e).slice(0,1000);
  writeJson(path.join(out,"request.json"),{schemaVersion:1,status:"rejected",issueNumber:env.ISSUE_NUMBER||null,error:msg});
  writeJson(path.join(out,"result.json"),{schemaVersion:1,status:"rejected",requestId:null,taskId:null,executionProfile:null,execution:fallbackExecution,requestedCommitSha:null,checkedOutCommitSha:null,controllerCommitSha:env.CONTROLLER_SHA||null,runner:{os:env.RUNNER_OS||process.platform,nodeVersion:process.version},commands:[],changedPaths:[],patchFile:null,artifacts:[],errors:[msg],startedAt:started,finishedAt:new Date().toISOString(),durationMs:0,limitations:["Request rejected before repository checkout."]});
  outputs({valid:"false"});
 }
}
if(require.main===module){try{main();}catch(e){process.stderr.write(String(e.message||e)+"\n");process.exitCode=1;}}
module.exports={MARKER,validateFilePath,isUiRuntimePath,isApplicationPath,isDocumentationPath,requiredTaskProfile,assertSufficientTaskProfile,extractIssueRequestText,dispatchPayload,shouldExecuteIssueEdit,parseIssueBody,normalizeExecution,canonicalJson,deriveRequestId,validateRequest,validateWriteSet,assertAuthorizedActor,main};
