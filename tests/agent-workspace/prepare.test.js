"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {applyFiles}=require("../../scripts/agent-workspace/prepare");
function temp(){return fs.mkdtempSync(path.join(os.tmpdir(),"agent-workspace-"));}
test("applies source writes and deletions in the workspace",()=>{const root=temp();fs.mkdirSync(path.join(root,"src"));fs.writeFileSync(path.join(root,"src/old.ts"),"old");const r=applyFiles({files:[{operation:"write",path:"src/new.ts",content:"new"},{operation:"delete",path:"src/old.ts"}]},root);assert.deepEqual(r,["src/new.ts","src/old.ts"]);assert.equal(fs.readFileSync(path.join(root,"src/new.ts"),"utf8"),"new");assert.equal(fs.existsSync(path.join(root,"src/old.ts")),false);fs.rmSync(root,{recursive:true,force:true});});
test("refuses symlinked directories",()=>{const root=temp(),outside=temp();fs.symlinkSync(outside,path.join(root,"src"),"dir");assert.throws(()=>applyFiles({files:[{operation:"write",path:"src/escape.txt",content:"no"}]},root));fs.rmSync(root,{recursive:true,force:true});fs.rmSync(outside,{recursive:true,force:true});});

test("rejects deletion of a path that does not exist",()=>{const root=temp();fs.mkdirSync(path.join(root,"src"));assert.throws(()=>applyFiles({files:[{operation:"delete",path:"src/missing.ts"}]},root),/delete target does not exist/);fs.rmSync(root,{recursive:true,force:true});});
