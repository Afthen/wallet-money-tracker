"use strict";
const fs=require("node:fs"),path=require("node:path"),{validateFilePath}=require("./request");
function ensureDirectory(root,relative){let cur=root;for(const part of relative.split("/").filter(Boolean)){cur=path.join(cur,part);if(fs.existsSync(cur)){const s=fs.lstatSync(cur);if(s.isSymbolicLink()||!s.isDirectory())throw Error("refusing symlink/non-directory path: "+relative);}else fs.mkdirSync(cur);}}
function applyFiles(request,workspace){
 const root=path.resolve(workspace);if(!fs.statSync(root).isDirectory())throw Error("workspace is not a directory.");const changed=[];
 for(const f of request.files){const rel=validateFilePath(f.path),target=path.resolve(root,...rel.split("/")),inside=path.relative(root,target);if(!inside||inside.startsWith(".."+path.sep)||path.isAbsolute(inside))throw Error("resolved path escaped workspace.");
  const parts=rel.split("/");ensureDirectory(root,parts.slice(0,-1).join("/"));
  if(fs.existsSync(target)){const s=fs.lstatSync(target);if(s.isSymbolicLink()||!s.isFile())throw Error("refusing symlink/non-file: "+rel);}
  if(f.operation==="delete"){if(!fs.existsSync(target))throw Error("delete target does not exist: "+rel);fs.unlinkSync(target);}else{const tmp=target+".agent-workspace-tmp";fs.writeFileSync(tmp,f.content,{encoding:"utf8",flag:"wx",mode:0o600});fs.renameSync(tmp,target);}changed.push(rel);
 }return changed;
}
function main(){const r=JSON.parse(fs.readFileSync(process.env.AGENT_WORKSPACE_REQUEST,"utf8")),changed=applyFiles(r,process.env.AGENT_WORKSPACE_DIR);fs.writeFileSync(path.join(process.env.AGENT_WORKSPACE_OUTPUT,"prepared.json"),JSON.stringify({schemaVersion:1,requestId:r.requestId,commitSha:r.commitSha,changedPaths:changed},null,2)+"\n");process.stdout.write("Applied "+changed.length+" bounded file operation(s).\n");}
if(require.main===module){try{main();}catch(e){process.stderr.write(String(e.message||e)+"\n");process.exitCode=1;}}
module.exports={ensureDirectory,applyFiles};
