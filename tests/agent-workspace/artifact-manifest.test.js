"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  MANIFEST_NAME, createManifest, writeManifest, verifyManifest
} = require("../../scripts/agent-workspace/artifact-manifest");

function temp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agent-workspace-manifest-"));
}

test("writes and verifies an empty artifact inventory", () => {
  const root = temp();
  try {
    const manifest = writeManifest(root);
    assert.deepEqual(manifest, {schemaVersion:1,algorithm:"sha256",files:[]});
    assert.deepEqual(verifyManifest(root), {valid:true,fileCount:0});
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test("generates byte-stable, sorted entries for all regular files", () => {
  const root = temp();
  try {
    fs.mkdirSync(path.join(root,"evidence"),{recursive:true});
    fs.writeFileSync(path.join(root,"z.log"),"last");
    fs.writeFileSync(path.join(root,"evidence","report.txt"),"report");
    fs.writeFileSync(path.join(root,"request.json"),"{}");
    const first = writeManifest(root);
    const firstBytes = fs.readFileSync(path.join(root,MANIFEST_NAME),"utf8");
    const second = writeManifest(root);
    const secondBytes = fs.readFileSync(path.join(root,MANIFEST_NAME),"utf8");
    assert.deepEqual(first,second);
    assert.equal(firstBytes,secondBytes);
    assert.deepEqual(first.files.map(file=>file.path),["evidence/report.txt","request.json","z.log"]);
    assert.deepEqual(verifyManifest(root),{valid:true,fileCount:3});
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test("detects modified bytes and incorrect declared sizes", () => {
  const root = temp();
  try {
    fs.writeFileSync(path.join(root,"result.json"),"original");
    const manifest = writeManifest(root);
    fs.writeFileSync(path.join(root,"result.json"),"tampered");
    assert.throws(()=>verifyManifest(root),/mismatch/);
    assert.throws(()=>verifyManifest(root,{...manifest,files:[{...manifest.files[0],size:1}]}),/mismatch/);
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test("detects missing and unexpected files", () => {
  const root = temp();
  try {
    fs.writeFileSync(path.join(root,"workspace.patch"),"patch");
    writeManifest(root);
    fs.rmSync(path.join(root,"workspace.patch"));
    assert.throws(()=>verifyManifest(root));
    fs.writeFileSync(path.join(root,"workspace.patch"),"patch");
    writeManifest(root);
    fs.writeFileSync(path.join(root,"unlisted.log"),"extra");
    assert.throws(()=>verifyManifest(root),/inventory/);
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test("rejects symbolic links and non-regular output entries", () => {
  const root = temp();
  const outside = temp();
  try {
    fs.writeFileSync(path.join(outside,"secret.txt"),"synthetic");
    fs.symlinkSync(path.join(outside,"secret.txt"),path.join(root,"linked.txt"));
    assert.throws(()=>createManifest(root),/symbolic link/);
    fs.unlinkSync(path.join(root,"linked.txt"));
    fs.symlinkSync(outside,path.join(root,"linked-dir"),"dir");
    assert.throws(()=>writeManifest(root),/symbolic link/);
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
    fs.rmSync(outside,{recursive:true,force:true});
  }
});

test("rejects unsafe, duplicate, unsorted, and malformed manifest entries", () => {
  const root = temp();
  try {
    const base = {schemaVersion:1,algorithm:"sha256",files:[]};
    const entry = {path:"safe.txt",size:0,sha256:"a".repeat(64)};
    for (const badPath of ["../escape","/absolute","a/../../b","a\\b","a//b"]) {
      assert.throws(()=>verifyManifest(root,{...base,files:[{...entry,path:badPath}]}));
    }
    assert.throws(()=>verifyManifest(root,{...base,files:[entry,entry]}),/unique|inventory/);
    assert.throws(()=>verifyManifest(root,{...base,files:[{...entry,path:"z"},{...entry,path:"a"}]}),/sorted/);
    assert.throws(()=>verifyManifest(root,{...base,files:[{...entry,sha256:"not-a-digest"}]}),/digest/);
    assert.throws(()=>verifyManifest(root,{...base,unexpected:true}),/schema/);
    assert.throws(()=>verifyManifest(root,{...base,files:[{...entry,path:"bad\\0path"}]}));
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
  }
});
