"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const {
  validateCommitSha, validateExecutionProfile, loadTask, validateResult,
  taskEnvironment, runCommand
} = require("../../scripts/agent-workspace/execute-runtime");
const {execute, collectPatch, copyEvidence} = require("../../scripts/agent-workspace/execute");
const taskDefinitions = require("../../scripts/agent-workspace/tasks.json");
const {finalize} = require("../../scripts/agent-workspace/finalize");
const {MANIFEST_NAME,createManifest,writeManifest,verifyManifest} = require("../../scripts/agent-workspace/artifact-manifest");
const {verifyArtifact} = require("../../scripts/agent-workspace/verify-artifact");
const { validateScenario, safeMessage } = require("../../scripts/agent-workspace/browser-inspector");
const { isHexSha, isSha256Digest, isPosixRelativePath, hasAsciiControlCharacters, hasControlCharacters, isLowercaseSlug, isPressKey, isScriptIdentifier, isCommandLogFilename } = require("../../scripts/structured-text");

function temporaryDirectory(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initializeRepository(root) {
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "base.js"), "module.exports = 1;\n");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({name:"workspace-fixture",version:"1.0.0",scripts:{}}));
  execFileSync("git", ["init", "-q"], {cwd:root});
  execFileSync("git", ["config", "user.name", "Workspace Test"], {cwd:root});
  execFileSync("git", ["config", "user.email", "workspace-test@example.invalid"], {cwd:root});
  execFileSync("git", ["add", "-A"], {cwd:root});
  execFileSync("git", ["commit", "-qm", "fixture base"], {cwd:root});
  return execFileSync("git", ["rev-parse", "HEAD"], {cwd:root,encoding:"utf8"}).trim();
}

test("accepts exact SHA-1 and SHA-256 commit identifiers", () => {
  assert.equal(validateCommitSha("a".repeat(40)), "a".repeat(40));
  assert.equal(validateCommitSha("B".repeat(64)), "b".repeat(64));
});

test("rejects abbreviated, malformed, and injected commit identifiers", () => {
  for (const value of ["", "a".repeat(39), "a".repeat(41), "g".repeat(40), "a".repeat(40) + "; echo bad", null, 42]) {
    assert.throws(() => validateCommitSha(value));
  }
});

test("loads only declared task identifiers, scripts, evidence paths, and bounded timeouts", () => {
  const definitions = {tasks:{safe:{description:"safe",requiresChromium:false,evidencePaths:[],outputPaths:[],commands:[
    {id:"unit",argv:["npm","run","test"],timeoutSeconds:30}
  ]}}};
  assert.equal(loadTask("safe", definitions).commands[0].argv[2], "test");
  assert.equal(loadTask("ui-quality").requiresChromium, true);
  assert.deepEqual(loadTask("ui-quality").evidencePaths, ["artifacts/ui-quality"]);
  for (const value of ["../safe", "safe;whoami", "", "unknown"]) assert.throws(() => loadTask(value, definitions));
  for (const command of [
    {id:"bad",argv:["bash","-c","echo pwned"],timeoutSeconds:30},
    {id:"bad",argv:["npm","run","test; echo pwned"],timeoutSeconds:30},
    {id:"bad",argv:["npm","run","test"],timeoutSeconds:0},
    {id:"bad",argv:["npm","run","test"],timeoutSeconds:1801}
  ]) assert.throws(() => loadTask("hostile", {tasks:{hostile:{description:"bad",requiresChromium:false,evidencePaths:[],commands:[command]}}}));
});

test("verification profiles enforce the intended local, application, and UI checks", () => {
  const tasks = taskDefinitions.tasks;
  assert.deepEqual(tasks["docs-checks"].commands.map(command => command.argv[2]), ["validate:agent", "validate:agent-tasks"]);
  assert.deepEqual(tasks["repository-checks"].commands.map(command => command.argv[2]), ["verify:local", "validate:agent-tasks"]);
  assert.ok(tasks["full-verification"].commands.some(command => command.argv[2] === "test:e2e"));
  assert.equal(loadTask("full-ui-verification").requiresChromium, true);
  for (const script of ["test:e2e", "ui-quality:markup", "ui-quality:accessibility", "ui-quality:geometry", "ui-quality:visual", "ui-quality:lighthouse"]) {
    assert.ok(tasks["full-ui-verification"].commands.some(command => command.argv[2] === script), script);
  }
});
test("accepts only the declared ephemeral runner backend", () => {
  assert.equal(validateExecutionProfile("github-hosted-ephemeral"), "github-hosted-ephemeral");
  for (const value of ["persistent-vm", "../runner", "", null]) assert.throws(() => validateExecutionProfile(value));
});

test("UI quality tooling installation suppresses package lifecycle scripts", () => {
  const installer = fs.readFileSync(path.join(__dirname, "../../scripts/ui-quality/install-tools.js"), "utf8");
  assert.ok(installer.includes("\"--ignore-scripts\""));
});

test("subprocess environment excludes GitHub and Actions credentials", () => {
  const previous = {PATH:process.env.PATH,HOME:process.env.HOME,GITHUB_TOKEN:process.env.GITHUB_TOKEN,ACTIONS_RUNTIME_TOKEN:process.env.ACTIONS_RUNTIME_TOKEN};
  process.env.GITHUB_TOKEN = "must-not-pass";
  process.env.ACTIONS_RUNTIME_TOKEN = "must-not-pass";
  const env = taskEnvironment("repository-checks");
  assert.equal(env.AGENT_WORKSPACE_TASK_ID, "repository-checks");
  assert.equal(env.CI, "true");
  assert.equal(env.AGENT_WORKSPACE_TASK, "true");
  assert.equal(env.npm_config_cache, path.join(process.env.HOME || "/home/runner", ".npm"));
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, path.join(process.env.HOME || "/home/runner", ".cache", "ms-playwright"));
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.ACTIONS_RUNTIME_TOKEN, undefined);
  for (const [key,value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test("times out a child process and reports bounded execution metadata", async () => {
  const dir = temporaryDirectory("agent-workspace-timeout-");
  const log = path.join(dir, "timeout.log");
  const result = await runCommand({argv:[process.execPath,"-e","setTimeout(() => {}, 5000)"],timeoutSeconds:1},process.cwd(),log);
  assert.equal(result.timedOut, true);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.overflow, false);
  assert.ok(result.durationMs >= 900 && result.durationMs < 5000);
  fs.rmSync(dir, {recursive:true,force:true});
});

test("executes the request end-to-end and returns a patch, bounded logs, and approved evidence", async () => {
  const root = temporaryDirectory("agent-workspace-e2e-");
  const output = temporaryDirectory("agent-workspace-output-");
  const bin = path.join(root, "fake-bin");
  fs.mkdirSync(bin);
  const sha = initializeRepository(root);
  fs.writeFileSync(path.join(root,"src","new.js"), "module.exports = 2;\n");
  const request = {
    schemaVersion:1,requestId:"test-run-1",taskId:"ui-quality",
    executionProfile:"github-hosted-ephemeral",commitSha:sha,
    files:[{operation:"write",path:"src/new.js",content:"module.exports = 2;\n"}]
  };
  const requestPath = path.join(output,"request.json");
  fs.writeFileSync(requestPath,JSON.stringify(request));
  fs.writeFileSync(path.join(output,"prepared.json"),JSON.stringify({
    schemaVersion:1,requestId:request.requestId,commitSha:sha,changedPaths:["src/new.js"]
  }));
  const fakeNpm = path.join(bin,"npm");
  fs.writeFileSync(fakeNpm,"#!/bin/sh\nmkdir -p artifacts/ui-quality\nprintf 'synthetic evidence\\n' > artifacts/ui-quality/report.txt\nexit 0\n");
  fs.chmodSync(fakeNpm,0o755);
  const priorPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + priorPath;
  try {
    const result = await execute({requestPath,workspace:root,outputDir:output,controllerSha:"b".repeat(40)});
    assert.equal(result.status,"success");
    assert.equal(result.requestedCommitSha,sha);
    assert.equal(result.checkedOutCommitSha,sha);
    assert.equal(result.candidateTreeSha,execFileSync("git",["write-tree"],{cwd:root,encoding:"utf8"}).trim().toLowerCase());
    assert.deepEqual(result.changedPaths,["src/new.js"]);
    assert.ok(result.artifacts.includes("workspace.patch"));
    assert.ok(result.artifacts.includes("evidence/artifacts/ui-quality/report.txt"));
    const patch = fs.readFileSync(path.join(output,"workspace.patch"),"utf8");
    assert.ok(patch.includes("src/new.js"));
    assert.ok(patch.includes("module.exports = 2"));
    assert.equal(fs.readFileSync(path.join(output,"evidence","artifacts","ui-quality","report.txt"),"utf8"),"synthetic evidence\n");
    assert.equal(result.commands.length,6);
    assert.equal(validateResult(result),result);
  } finally {
    process.env.PATH = priorPath;
    fs.rmSync(root,{recursive:true,force:true});
    fs.rmSync(output,{recursive:true,force:true});
  }
});

test("refuses evidence paths that traverse a symlinked parent", () => {
  const root = temporaryDirectory("agent-workspace-evidence-");
  const outside = temporaryDirectory("agent-workspace-outside-");
  const output = temporaryDirectory("agent-workspace-evidence-output-");
  fs.writeFileSync(path.join(outside, "secret.txt"), "not evidence");
  fs.symlinkSync(outside, path.join(root, "artifacts"), "dir");
  assert.throws(() => copyEvidence(root, output, ["artifacts/ui-quality"]), /symbolic link/);
  fs.rmSync(root, {recursive:true,force:true});
  fs.rmSync(outside, {recursive:true,force:true});
  fs.rmSync(output, {recursive:true,force:true});
});


test("refuses symlinked targets in generated patch paths", () => {
  const root = temporaryDirectory("agent-workspace-patch-symlink-");
  const output = temporaryDirectory("agent-workspace-patch-symlink-output-");
  fs.mkdirSync(path.join(root, "js"), {recursive:true});
  fs.writeFileSync(path.join(root, "js", "domain.js"), "module.exports = 1;\\n");
  initializeRepository(root);
  fs.rmSync(path.join(root, "js", "domain.js"));
  const outside = path.join(output, "outside.js");
  fs.symlinkSync(path.join(output, "missing-target.js"), path.join(root, "js", "domain.js"));
  assert.throws(() => collectPatch(root, output, [], ["js/domain.js"]), /symbolic link/);
  fs.rmSync(root, {recursive:true,force:true});
  fs.rmSync(output, {recursive:true,force:true});
});

test("returns declared generated outputs together with requested source edits", () => {
  const root = temporaryDirectory("agent-workspace-patch-");
  const output = temporaryDirectory("agent-workspace-patch-output-");
  fs.mkdirSync(path.join(root, "js"), {recursive:true});
  fs.writeFileSync(path.join(root, "js", "domain.js"), "module.exports = 1;\\n");
  const sha = initializeRepository(root);
  fs.writeFileSync(path.join(root, "src", "requested.js"), "module.exports = 2;\\n");
  fs.writeFileSync(path.join(root, "js", "domain.js"), "module.exports = 2;\\n");
  const result = collectPatch(root, output, ["src/requested.js"], ["js/domain.js"]);
  assert.deepEqual(result.changedPaths, ["js/domain.js", "src/requested.js"]);
  assert.equal(result.candidateTreeSha,execFileSync("git",["write-tree"],{cwd:root,encoding:"utf8"}).trim().toLowerCase());
  const patch = fs.readFileSync(path.join(output, "workspace.patch"), "utf8");
  assert.ok(patch.includes("js/domain.js"));
  assert.ok(patch.includes("src/requested.js"));
    assert.ok(patch.includes("module.exports = 2"));
  fs.rmSync(root, {recursive:true,force:true});
  fs.rmSync(output, {recursive:true,force:true});
});

test("treats Git pathspec metacharacters as literal filenames", () => {
  const root = temporaryDirectory("agent-workspace-literal-path-");
  const output = temporaryDirectory("agent-workspace-literal-output-");
  fs.mkdirSync(path.join(root, "src"), {recursive:true});
  fs.writeFileSync(path.join(root, "src", "*"), "literal file\\n");
  fs.writeFileSync(path.join(root, "src", "other.js"), "must not be staged\\n");
  initializeRepository(root);
  fs.writeFileSync(path.join(root, "src", "*"), "changed literal file\\n");
  const result = collectPatch(root, output, ["src/*"]);
  assert.deepEqual(result.changedPaths, ["src/*"]);
  const patch = fs.readFileSync(path.join(output, "workspace.patch"), "utf8");
  assert.ok(patch.includes("src/*"));
  assert.ok(!patch.includes("other.js"));
  fs.rmSync(root, {recursive:true,force:true});
  fs.rmSync(output, {recursive:true,force:true});
});

test("validates machine-readable outcomes and rejects inconsistent success records", () => {
  const sha = "a".repeat(64);
  const result = {
    schemaVersion:1,status:"success",requestId:"issue-123",taskId:"repository-checks",
    executionProfile:"github-hosted-ephemeral",requestedCommitSha:sha,checkedOutCommitSha:sha,candidateTreeSha:sha,
    execution:{taskId:"repository-checks",executionId:"exec-test-001",eventId:"evt-test-001",occurredAt:"2026-12-14T00:00:00Z",runId:null,iteration:1,maxIterations:5,parentExecutionId:null,parentCheckpointSha256:null,timeBudgetSeconds:1800,outputBudgetBytes:5242880,fileBudget:20},
    controllerCommitSha:null,runner:{os:"linux",nodeVersion:"v22"},
    startedAt:"2026-12-14T00:00:00.000Z",finishedAt:"2026-12-14T00:01:00.000Z",durationMs:60000,
    commands:[{id:"unit",argv:["npm","run","test"],logFile:"command-01.log",exitCode:0,logBytes:128,overflow:false,timedOut:false,durationMs:1000}],
    changedPaths:[],patchFile:"workspace.patch",artifacts:["workspace.patch"],errors:[],limitations:[]
  };
  assert.equal(validateResult(result),result);
  assert.throws(()=>validateResult({...result,commands:[{...result.commands[0],logFile:"bad.log"}]}));
  assert.throws(()=>validateResult({...result,commands:[{...result.commands[0],timedOut:true}]}));
  assert.throws(()=>validateResult({...result,commands:[{...result.commands[0],logBytes:5242881}]}));
  assert.throws(()=>validateResult({...result,candidateTreeSha:undefined}));
  assert.throws(()=>validateResult({...result,candidateTreeSha:"not-a-tree-sha"}),/candidate tree SHA/);
});


test("finalizes early setup failures into the complete result contract", () => {
  const output = temporaryDirectory("agent-workspace-finalize-");
  fs.writeFileSync(path.join(output,"result.json"),JSON.stringify({
    schemaVersion:1,status:"not_started",errors:["runner setup did not complete"],commands:[],changedPaths:[],artifacts:[]
  }));
  const result = finalize(output,{
    controlCheckout:"success",nodeSetup:"success",request:"success",
    targetCheckout:"failure",prepare:"skipped",dependencies:"skipped",
    uiTools:"skipped",browser:"skipped",execute:"skipped"
  });
  assert.equal(result.status,"failure");
  assert.equal(typeof result.runner.os,"string");
  assert.equal(result.requestId,null);
  assert.equal(result.patchFile,null);
  assert.equal(result.candidateTreeSha,null);
  assert.ok(result.errors.some(error=>error.includes("targetCheckout")));
  assert.ok(Number.isFinite(Date.parse(result.finishedAt)));
  fs.rmSync(output,{recursive:true,force:true});
});


test("writes and verifies an empty artifact inventory", () => {
  const root = temporaryDirectory("agent-workspace-manifest-");
  try {
    const manifest = writeManifest(root);
    assert.deepEqual(manifest, {schemaVersion:1,algorithm:"sha256",files:[]});
    assert.deepEqual(verifyManifest(root), {valid:true,fileCount:0});
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
  }
});

test("generates byte-stable, sorted entries for all regular files", () => {
  const root = temporaryDirectory("agent-workspace-manifest-");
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
  const root = temporaryDirectory("agent-workspace-manifest-");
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
  const root = temporaryDirectory("agent-workspace-manifest-");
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
  const root = temporaryDirectory("agent-workspace-manifest-");
  const outside = temporaryDirectory("agent-workspace-manifest-outside-");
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
  const root = temporaryDirectory("agent-workspace-manifest-");
  try {
    const base = {schemaVersion:1,algorithm:"sha256",files:[]};
    const entry = {path:"safe.txt",size:0,sha256:"a".repeat(64)};
    for (const badPath of ["../escape","/absolute","a/../../b","a\\\\b","a//b","bad\\0path"]) {
      assert.throws(()=>verifyManifest(root,{...base,files:[{...entry,path:badPath}]}));
    }
    assert.throws(()=>verifyManifest(root,{...base,files:[entry,entry]}),/unique/);
    assert.throws(()=>verifyManifest(root,{...base,files:[{...entry,path:"z"},{...entry,path:"a"}]}),/sorted/);
    assert.throws(()=>verifyManifest(root,{...base,files:[{...entry,sha256:"not-a-digest"}]}),/digest/);
    assert.throws(()=>verifyManifest(root,{...base,unexpected:true}),/schema/);
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
  }
});


function writeIndependentArtifactFixture(root, files) {
  const entries = [];
  for (const [relative, content] of Object.entries(files).sort(([a],[b])=>a.localeCompare(b))) {
    const target = path.join(root,...relative.split("/"));
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target,content);
    const bytes = Buffer.from(content);
    entries.push({path:relative,size:bytes.length,sha256:crypto.createHash("sha256").update(bytes).digest("hex")});
  }
  fs.writeFileSync(path.join(root,"SHA256SUMS.json"),JSON.stringify({schemaVersion:1,algorithm:"sha256",files:entries},null,2)+"\n");
}

function createArtifactArchive(directory) {
  const archive = path.join(directory,"artifact.zip");
  fs.writeFileSync(archive,"synthetic zip container bytes");
  const digest = crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  return {archive,digest};
}

test("independently verifies the extracted manifest and GitHub ZIP digest", async () => {
  const root = temporaryDirectory("agent-workspace-consumer-");
  const output = temporaryDirectory("agent-workspace-consumer-zip-");
  try {
    writeIndependentArtifactFixture(root,{"request.json":"{}","evidence/report.txt":"synthetic evidence","result.json":"{\"status\":\"success\"}"});
    const {archive,digest} = createArtifactArchive(output);
    const result = await verifyArtifact({artifactDirectory:root,archivePath:archive,expectedArchiveSha256:"sha256:"+digest});
    assert.deepEqual(result,{ok:true,manifestSchemaVersion:1,fileCount:3,archiveSha256:digest,archiveSize:Buffer.byteLength("synthetic zip container bytes")});
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
    fs.rmSync(output,{recursive:true,force:true});
  }
});

test("rejects an outer ZIP digest that differs from GitHub artifact metadata", async () => {
  const root = temporaryDirectory("agent-workspace-consumer-");
  const output = temporaryDirectory("agent-workspace-consumer-zip-");
  try {
    writeIndependentArtifactFixture(root,{"result.json":"synthetic"});
    const {archive} = createArtifactArchive(output);
    await assert.rejects(()=>verifyArtifact({artifactDirectory:root,archivePath:archive,expectedArchiveSha256:"0".repeat(64)}),/GitHub artifact API digest/);
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
    fs.rmSync(output,{recursive:true,force:true});
  }
});

test("rejects modified bytes, missing files, and unlisted files", async () => {
  const root = temporaryDirectory("agent-workspace-consumer-");
  const output = temporaryDirectory("agent-workspace-consumer-zip-");
  try {
    writeIndependentArtifactFixture(root,{"result.json":"original"});
    const {archive,digest} = createArtifactArchive(output);
    fs.writeFileSync(path.join(root,"result.json"),"tampered");
    await assert.rejects(()=>verifyArtifact({artifactDirectory:root,archivePath:archive,expectedArchiveSha256:digest}),/mismatch/);
    writeIndependentArtifactFixture(root,{"result.json":"original"});
    fs.rmSync(path.join(root,"result.json"));
    await assert.rejects(()=>verifyArtifact({artifactDirectory:root,archivePath:archive,expectedArchiveSha256:digest}),/inventory/);
    writeIndependentArtifactFixture(root,{"result.json":"original"});
    fs.writeFileSync(path.join(root,"extra.log"),"unlisted");
    await assert.rejects(()=>verifyArtifact({artifactDirectory:root,archivePath:archive,expectedArchiveSha256:digest}),/inventory/);
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
    fs.rmSync(output,{recursive:true,force:true});
  }
});

test("rejects malformed manifests and unsafe paths independently of the generator", async () => {
  const root = temporaryDirectory("agent-workspace-consumer-");
  const output = temporaryDirectory("agent-workspace-consumer-zip-");
  try {
    writeIndependentArtifactFixture(root,{"result.json":"synthetic"});
    const {archive,digest} = createArtifactArchive(output);
    const manifestPath = path.join(root,"SHA256SUMS.json");
    const valid = JSON.parse(fs.readFileSync(manifestPath,"utf8"));
    const badSize = {...valid,files:[{...valid.files[0],size:valid.files[0].size+1}]};
    fs.writeFileSync(manifestPath,JSON.stringify(badSize));
    await assert.rejects(()=>verifyArtifact({artifactDirectory:root,archivePath:archive,expectedArchiveSha256:digest}),/mismatch/);
    fs.writeFileSync(manifestPath,JSON.stringify(valid));
    for (const bad of [
      {...valid,unexpected:true},
      {...valid,files:[{...valid.files[0],path:"../escape"}]},
      {...valid,files:[{...valid.files[0],path:"C:/escape"}]},
      {...valid,files:[{...valid.files[0],path:"bad\u0001name"}]},
      {...valid,files:[valid.files[0],valid.files[0]]},
      {...valid,files:[{...valid.files[0],sha256:"bad"}]}
    ]) {
      fs.writeFileSync(manifestPath,JSON.stringify(bad));
      await assert.rejects(()=>verifyArtifact({artifactDirectory:root,archivePath:archive,expectedArchiveSha256:digest}));
    }
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
    fs.rmSync(output,{recursive:true,force:true});
  }
});

test("rejects symbolic links in extracted artifacts and a symlinked ZIP", async () => {
  const root = temporaryDirectory("agent-workspace-consumer-");
  const outside = temporaryDirectory("agent-workspace-consumer-outside-");
  const output = temporaryDirectory("agent-workspace-consumer-zip-");
  try {
    writeIndependentArtifactFixture(root,{"result.json":"synthetic"});
    const {archive,digest} = createArtifactArchive(output);
    fs.writeFileSync(path.join(outside,"secret.txt"),"synthetic");
    fs.symlinkSync(path.join(outside,"secret.txt"),path.join(root,"linked.txt"));
    await assert.rejects(()=>verifyArtifact({artifactDirectory:root,archivePath:archive,expectedArchiveSha256:digest}),/symbolic link/);
    fs.unlinkSync(path.join(root,"linked.txt"));
    const linkedArchive = path.join(output,"linked.zip");
    fs.symlinkSync(archive,linkedArchive);
    await assert.rejects(()=>verifyArtifact({artifactDirectory:root,archivePath:linkedArchive,expectedArchiveSha256:digest}),/regular file/);
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
    fs.rmSync(outside,{recursive:true,force:true});
    fs.rmSync(output,{recursive:true,force:true});
  }
});


test("rejects non-regular filesystem entries in extracted artifacts", async () => {
  if (process.platform === "win32") return;
  const root = temporaryDirectory("agent-workspace-consumer-");
  const output = temporaryDirectory("agent-workspace-consumer-zip-");
  try {
    writeIndependentArtifactFixture(root,{"result.json":"synthetic"});
    const {archive,digest} = createArtifactArchive(output);
    const fifo = path.join(root,"unexpected-pipe");
    execFileSync("mkfifo",[fifo]);
    await assert.rejects(()=>verifyArtifact({artifactDirectory:root,archivePath:archive,expectedArchiveSha256:digest}),/non-regular entry/);
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
    fs.rmSync(output,{recursive:true,force:true});
  }
});


// Immutable external GitHub Actions reference contract.
function collectWorkflowSources(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .sort((left, right) => left.name.localeCompare(right.name))
    .map(entry => ({
      file: entry.name,
      content: fs.readFileSync(path.join(directory, entry.name), "utf8")
    }));
}

function validateActionPins(workflows, entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error("The action lock must contain at least one entry.");
  const lock = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry.action !== "string" || typeof entry.repository !== "string" ||
        typeof entry.releaseTag !== "string" || !/^[0-9a-f]{40}$/.test(entry.sha) ||
        entry.pinnedRef !== entry.action + "@" + entry.sha ||
        !(entry.action === entry.repository || entry.action.startsWith(entry.repository + "/"))) {
      throw new Error("Malformed action lock entry: " + JSON.stringify(entry));
    }
    if (lock.has(entry.pinnedRef)) throw new Error("Duplicate action lock entry: " + entry.pinnedRef);
    lock.set(entry.pinnedRef, entry);
  }

  const observed = new Set();
  const pattern = /^\s*(?:-\s*)?uses:\s*([^\s#]+)/gm;
  for (const workflow of workflows) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(workflow.content))) {
      const reference = match[1];
      if (reference.startsWith("./")) continue;
      const separator = reference.lastIndexOf("@");
      if (separator < 1) throw new Error(workflow.file + ": action reference is not pinned: " + reference);
      const action = reference.slice(0, separator);
      const sha = reference.slice(separator + 1);
      const canonicalReusableWorkflows = new Set([
        "Afthen/wallet-money-tracker/.github/workflows/agent-task-graph-core.yml@main",
        "Afthen/wallet-money-tracker/.github/workflows/branch-lifecycle-core.yml@main"
      ]);
      if (canonicalReusableWorkflows.has(reference)) continue;
      if (action.includes("/.github/workflows/") && sha === "main") {
        throw new Error(workflow.file + ": reusable workflow is not an approved canonical core: " + reference);
      }
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(action) ||
          !/^[0-9a-f]{40}$/.test(sha)) {
        throw new Error(workflow.file + ": action reference must use a full lowercase 40-character commit SHA: " + reference);
      }
      if (!lock.has(reference)) throw new Error(workflow.file + ": action reference is missing from the lock or has drifted: " + reference);
      observed.add(reference);
    }
  }

  for (const reference of lock.keys()) {
    if (!observed.has(reference)) throw new Error("Unused action lock entry: " + reference);
  }
  return { workflowCount: workflows.length, actionReferenceCount: observed.size };
}

test("every repository workflow uses only locked immutable action commit references", () => {
  const root = path.resolve(__dirname, "../..");
  const lock = JSON.parse(fs.readFileSync(path.join(root, "config/github-actions-lock.json"), "utf8"));
  assert.equal(lock.schemaVersion, 1);
  const result = validateActionPins(
    collectWorkflowSources(path.join(root, ".github/workflows")),
    lock.actions
  );
  assert.equal(result.workflowCount > 0, true);
  assert.equal(result.actionReferenceCount, lock.actions.length);
});

test("detects sequence-style inline uses keys", () => {
  const sha = "a".repeat(40);
  const reference = "actions/checkout@" + sha;
  const result = validateActionPins([{file:"fixture.yml",content:"steps:\n  - uses: " + reference + "\n"}], [
    {action:"actions/checkout",repository:"actions/checkout",releaseTag:"v4",sha,pinnedRef:reference}
  ]);
  assert.equal(result.actionReferenceCount, 1);
});

test("allows only canonical same-repository reusable audit cores pinned to main", () => {
  const sha = "a".repeat(40);
  const checkout = "actions/checkout@" + sha;
  const allowed = [
    "Afthen/wallet-money-tracker/.github/workflows/agent-task-graph-core.yml@main",
    "Afthen/wallet-money-tracker/.github/workflows/branch-lifecycle-core.yml@main"
  ];
  const content = "uses: " + checkout + "\nuses: " + allowed.join("\nuses: ") + "\n";
  const lock = [{ action: "actions/checkout", repository: "actions/checkout", releaseTag: "v4", sha, pinnedRef: checkout }];
  assert.equal(validateActionPins([{ file: "caller.yml", content }], lock).actionReferenceCount, 1);
  for (const reference of [
    "Afthen/other-repo/.github/workflows/agent-task-graph-core.yml@main",
    "Afthen/wallet-money-tracker/.github/workflows/agent-task-graph-core.yml@master",
    "Afthen/wallet-money-tracker/.github/workflows/untrusted.yml@main"
  ]) {
    assert.throws(() => validateActionPins([{ file: "caller.yml", content: "uses: " + checkout + "\nuses: " + reference }], lock));
  }
});

test("rejects mutable version tags and abbreviated commit references", () => {
  for (const reference of ["actions/checkout@v4", "actions/checkout@abc123", "actions/checkout@" + "a".repeat(40).toUpperCase()]) {
    assert.throws(() => validateActionPins([{file:"fixture.yml",content:"steps:\n  - uses: " + reference + "\n"}], [
      {action:"actions/checkout",repository:"actions/checkout",releaseTag:"v4",sha:"a".repeat(40),pinnedRef:"actions/checkout@"+"a".repeat(40)}
    ]));
  }
});

test("rejects unknown pinned actions and lock drift", () => {
  const lock = [{action:"actions/checkout",repository:"actions/checkout",releaseTag:"v4",sha:"a".repeat(40),pinnedRef:"actions/checkout@"+"a".repeat(40)}];
  assert.throws(() => validateActionPins([{file:"fixture.yml",content:"uses: actions/setup-node@"+"b".repeat(40)}],lock),/missing from the lock/);
  assert.throws(() => validateActionPins([{file:"fixture.yml",content:"uses: actions/checkout@"+"b".repeat(40)}],lock),/missing from the lock/);
});

test("rejects duplicate, malformed, and unused lock entries", () => {
  const entry = {action:"actions/checkout",repository:"actions/checkout",releaseTag:"v4",sha:"a".repeat(40),pinnedRef:"actions/checkout@"+"a".repeat(40)};
  assert.throws(() => validateActionPins([{file:"fixture.yml",content:"uses: " + entry.pinnedRef}], [entry,entry]),/Duplicate/);
  assert.throws(() => validateActionPins([{file:"fixture.yml",content:"uses: " + entry.pinnedRef}], [{...entry,sha:"short"}]),/Malformed/);
  assert.throws(() => validateActionPins([{file:"fixture.yml",content:"uses: " + entry.pinnedRef}], [entry,{...entry,action:"actions/setup-node",repository:"actions/setup-node",sha:"b".repeat(40),pinnedRef:"actions/setup-node@"+"b".repeat(40)}]),/Unused/);
});



test("shared character validators enforce canonical ASCII and POSIX boundaries", () => {
  assert.equal(isHexSha("a".repeat(40)), true);
  assert.equal(isHexSha("g".repeat(40)), false);
  assert.equal(isSha256Digest("f".repeat(64)), true);
  assert.equal(isSha256Digest("F".repeat(64)), false);
  assert.equal(isPosixRelativePath("artifacts/report.json"), true);
  assert.equal(isPosixRelativePath("a/\u0085b"), false);
  for (const value of ["", "/absolute", "../escape", "a//b", "a/./b", "a/../b", "a\\\\b", "a:\\b", "a/\u0001"]) {
    assert.equal(isPosixRelativePath(value), false, JSON.stringify(value));
  }
  assert.equal(hasAsciiControlCharacters("safe text"), false);
  assert.equal(hasAsciiControlCharacters("bad\u0007text"), true);
  assert.equal(hasControlCharacters("bad\u0085text"), true);
  assert.equal(isLowercaseSlug("screen-2", 40, true), true);
  assert.equal(isLowercaseSlug("bad_name", 40, true), false);
  assert.equal(isPressKey("ArrowLeft"), true);
  assert.equal(isPressKey("Arrow Left"), false);
  assert.equal(isScriptIdentifier("ui-quality:install"), true);
  assert.equal(isScriptIdentifier("UI quality"), false);
  assert.equal(isCommandLogFilename("command-01.log"), true);
  assert.equal(isCommandLogFilename("command-1.log"), false);
});

test("browser inspector validates scenario names and redacts URLs without regex extraction", () => {
  const scenario = {
    schemaVersion: 1,
    name: "smoke-1",
    viewport: { width: 390, height: 844 },
    actions: [
      { type: "press", selector: "#submit", key: "Enter" },
      { type: "screenshot", name: "after-submit" }
    ]
  };
  assert.equal(validateScenario(scenario), scenario);
  assert.throws(() => validateScenario({ ...scenario, name: "bad name" }), /safe name/);
  assert.throws(() => validateScenario({ ...scenario, actions: [{ type: "navigate", path: "/%2e%2e/escape" }] }), /same-origin absolute path/);
  assert.throws(() => validateScenario({ ...scenario, actions: [{ type: "click", selector: "button\n" }] }), /bounded selector/);
  assert.throws(() => validateScenario({ ...scenario, actions: [{ type: "click", selector: "button\u0085" }] }), /bounded selector/);
  assert.throws(() => validateScenario({ ...scenario, actions: [{ type: "press", selector: "#submit", key: "Arrow Up" }] }), /key vocabulary/);
  assert.equal(
    safeMessage("failed https://user:secret@example.test/a?token=private#fragment"),
    "failed https://example.test/a"
  );
  assert.equal(safeMessage("bad URL https://[broken"), "bad URL [invalid-url]");
});


test("task environment exposes only a valid registered workspace task identity", () => {
  assert.equal(taskEnvironment("repository-checks").AGENT_WORKSPACE_TASK_ID, "repository-checks");
  assert.throws(() => taskEnvironment("../untrusted"), /valid registered task identifier/);
});
