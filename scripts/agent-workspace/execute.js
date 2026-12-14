#!/usr/bin/env node
"use strict";
const fs=require("node:fs");
const path=require("node:path");
const {execFileSync}=require("node:child_process");
const {runCommand,loadTask,validateCommitSha,validateExecutionProfile,validateResult}=require("./execute-runtime");

async function main(){
  const outputDir=process.env.AGENT_WORKSPACE_OUTPUT;
  const requestPath=process.env.AGENT_WORKSPACE_REQUEST;
  const workspace=process.env.AGENT_WORKSPACE_DIR;
  const startedAt=new Date().toISOString(),started=Date.now();
  let request=null,checkedOutCommitSha=null;
  const commands=[],changedPaths=[],artifacts=[],errors=[];
  try{
    if(!outputDir||!requestPath||!workspace)throw new Error("workspace request, source, and output paths are required.");
    fs.mkdirSync(outputDir,{recursive:true});
    request=JSON.parse(fs.readFileSync(requestPath,"utf8"));
    const commitSha=validateCommitSha(request.commitSha);
    const profile=validateExecutionProfile(request.executionProfile);
    const task=loadTask(request.taskId);
    checkedOutCommitSha=execFileSync("git",["rev-parse","HEAD"],{cwd:workspace,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim().toLowerCase();
    if(checkedOutCommitSha!==commitSha)throw new Error("checked-out HEAD differs from requested commit SHA.");
    const prepared=JSON.parse(fs.readFileSync(path.join(outputDir,"prepared.json"),"utf8"));
    const expected=request.files.map(f=>f.path);
    if(prepared.requestId!==request.requestId||prepared.commitSha!==commitSha||prepared.changedPaths.join("\n")!==expected.join("\n"))throw new Error("prepared file inventory does not match request.");
    changedPaths.push(...prepared.changedPaths);
    for(let i=0;i<task.commands.length;i++){
      const command=task.commands[i],logFile="command-"+String(i+1).padStart(2,"0")+".log";
      const outcome=await runCommand(command,workspace,path.join(outputDir,logFile));
      commands.push({id:command.id,argv:command.argv,logFile,...outcome});
      artifacts.push(logFile);
      if(outcome.exitCode!==0||outcome.overflow||outcome.timedOut){errors.push("command failed: "+command.id);break;}
    }
    let patch="";
    if(changedPaths.length){
      execFileSync("git",["add","-A","--",...changedPaths],{cwd:workspace,stdio:["ignore","pipe","pipe"]});
      const bytes=execFileSync("git",["diff","--cached","--binary","--no-ext-diff","HEAD","--",...changedPaths],{cwd:workspace,maxBuffer:8*1024*1024});
      if(bytes.length>2*1024*1024)throw new Error("workspace patch exceeds 2 MiB.");
      patch=bytes;
    }
    fs.writeFileSync(path.join(outputDir,"workspace.patch"),patch);
    artifacts.push("workspace.patch");
    const evidence=copyEvidence(workspace,outputDir,task.evidencePaths||[]);
    artifacts.push(...evidence);
    const result=validateResult({
      schemaVersion:1,status:errors.length?"failure":"success",requestId:request.requestId,taskId:request.taskId,
      executionProfile:profile,requestedCommitSha:commitSha,checkedOutCommitSha,
      controllerCommitSha:process.env.CONTROLLER_SHA||null,
      runner:{os:process.env.RUNNER_OS||process.platform,nodeVersion:process.version},
      startedAt,finishedAt:new Date().toISOString(),durationMs:Date.now()-started,
      commands,changedPaths,patchFile:"workspace.patch",artifacts:[...new Set(artifacts)],errors,
      limitations:["Hosted runner filesystem is ephemeral; only returned artifacts persist.","Task subprocesses receive no GitHub token, Actions runtime token, or repository write credential.","Only requested source paths are returned as a patch; task evidence is limited to committed allowlisted directories."]
    });
    fs.writeFileSync(path.join(outputDir,"result.json"),JSON.stringify(result,null,2)+"\n");
    return result;
  }catch(error){
    errors.push(String(error.message||error).slice(0,1000));
    const result={
      schemaVersion:1,status:"failure",requestId:request&&request.requestId||null,taskId:request&&request.taskId||null,
      executionProfile:request&&request.executionProfile||null,requestedCommitSha:request&&request.commitSha||null,
      checkedOutCommitSha,controllerCommitSha:process.env.CONTROLLER_SHA||null,
      runner:{os:process.env.RUNNER_OS||process.platform,nodeVersion:process.version},
      startedAt,finishedAt:new Date().toISOString(),durationMs:Date.now()-started,
      commands,changedPaths,patchFile:null,artifacts,errors,
      limitations:["Execution failed; inspect bounded logs and workflow step outcomes."]
    };
    if(outputDir){fs.mkdirSync(outputDir,{recursive:true});fs.writeFileSync(path.join(outputDir,"result.json"),JSON.stringify(result,null,2)+"\n");}
    return result;
  }
}
function copyEvidence(workspace,outputDir,directories){
  const root=path.resolve(workspace),dest=path.join(outputDir,"evidence");
  let count=0,total=0;const copied=[];
  function walk(source,relative){
    const stat=fs.lstatSync(source);
    if(stat.isSymbolicLink())return;
    if(stat.isDirectory()){
      for(const name of fs.readdirSync(source).sort())walk(path.join(source,name),path.posix.join(relative,name));
      return;
    }
    if(!stat.isFile())return;
    count++;total+=stat.size;
    if(count>100||total>40*1024*1024)throw new Error("evidence exceeds 100 files or 40 MiB.");
    const target=path.join(dest,...relative.split("/"));
    fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(source,target);
    copied.push("evidence/"+relative);
  }
  for(const directory of directories){
    if(typeof directory!=="string"||directory.startsWith("/")||directory.split("/").some(x=>!x||x==="."||x===".."))throw new Error("task evidence path is invalid.");
    const source=path.resolve(root,directory),rel=path.relative(root,source);
    if(!rel||rel.startsWith(".."+path.sep)||path.isAbsolute(rel))throw new Error("task evidence path escaped workspace.");
    if(fs.existsSync(source))walk(source,directory);
  }
  return copied;
}
module.exports={copyEvidence,main};
if(require.main===module)main().then(r=>{process.stdout.write("Workspace task "+(r.taskId||"unknown")+": "+r.status+"\n");if(r.status!=="success")process.exitCode=1;});
