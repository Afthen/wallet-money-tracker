"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
test("expiring lease registry schema and implementation are removed",()=>{
 assert.equal(fs.existsSync(path.join(__dirname,"../scripts/agent-lease-registry.js")),false);
 assert.equal(fs.existsSync(path.join(__dirname,"../schemas/agent-lease-registry.v1.schema.json")),false);
});
test("durable reservation schema has no TTL, renewal, workflow-run, or expiry ownership fields",()=>{
 const schema=JSON.parse(fs.readFileSync(path.join(__dirname,"../schemas/agent-reservation-registry.v1.schema.json"),"utf8"));
 const serialized=JSON.stringify(schema);
 for(const legacy of ["expiresAt","expires_at","renewedAt","workflowRunId","executionId","ttlSeconds"]) assert.ok(!serialized.includes(legacy),legacy+" must not be persisted in durable task ownership");
 const registry=fs.readFileSync(path.join(__dirname,"../scripts/agent-reservation-registry.js"),"utf8");
 assert.ok(registry.includes("targetBranchSha"));
 assert.ok(registry.includes("fencingToken"));
 for(const legacy of ["expiresAt","renewedAt","workflowRunId","ttlSeconds","MIN_TTL_SECONDS"]) assert.ok(!registry.includes(legacy),legacy+" must not exist in durable reservation implementation");
});
