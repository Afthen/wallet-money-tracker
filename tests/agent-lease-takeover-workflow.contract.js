"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
test("takeover workflow is a thin JSON-policy and JavaScript adapter",()=>{
 const w=fs.readFileSync(path.join(__dirname,"../.github/workflows/agent-lease-takeover-probe.yml"),"utf8"),policy=require("../config/agent-lease-takeover-probe.v1.json");
 assert.match(w,/types: \[opened\]/);assert.match(w,/group: agent-lease-takeover-probe/);
 assert.match(w,/github\.actor == github\.repository_owner/);assert.match(w,/github\.event\.issue\.user\.login == github\.repository_owner/);
 assert.match(w,/needs: \[prepare_takeover, preflight_takeover\]/);
 assert.match(w,/agent-lease-takeover-probe\.js seed-request/);assert.match(w,/agent-lease-takeover-probe\.js takeover-request/);
 assert.match(w,/require\("\.\/scripts\/agent-lease-takeover-probe"\)/);
 assert.equal(policy.seedTtlSeconds,60);assert.equal(policy.takeoverTtlSeconds,1800);assert.equal(policy.seedExpiryWaitSeconds,75);
 assert.doesNotMatch(w,/script:\s*\|\n\s+const owner/);assert.doesNotMatch(w,/workflow_dispatch:/);
 assert.ok(w.split("\n").length<230,"workflow should contain orchestration only");
});
