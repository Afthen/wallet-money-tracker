const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {validateTaskGraph,pathsOverlap}=require("../scripts/validate-agent-task-graph");
const fixture=name=>JSON.parse(fs.readFileSync(path.join(__dirname,"fixtures/agent-task-graph",name),"utf8"));
const metadata=(issue,parent,children,writeSet=[],sharedResources=[])=>({schemaVersion:1,issue,parent,children,dependencies:[],writeSet,sharedResources,readiness:"ready",blockers:[],checkpoint:{state:"test",branch:"test-branch",base:"abcdef1234567",nextAction:"run tests"}});
const wrapped=value=>({number:value.issue,body:["<!-- agent-task:v1 -->",String.fromCharCode(96).repeat(3)+"json",JSON.stringify(value),String.fromCharCode(96).repeat(3),"<!-- /agent-task:v1 -->"].join(String.fromCharCode(10))});
test("accepts reciprocal hierarchy with disjoint active write sets",()=>assert.deepEqual(validateTaskGraph(fixture("valid-disjoint.json")),[]));
test("rejects exact and ancestor/descendant write-set collisions",()=>{const e=validateTaskGraph(fixture("overlap.json"));assert.ok(e.some(x=>x.includes("write-set collision")&&x.includes("#101")&&x.includes("#102")));assert.equal(pathsOverlap("src/module/","src/module/file.ts"),true);assert.equal(pathsOverlap("src/a.ts","src/b.ts"),false);});
test("rejects missing reciprocal links",()=>{const e=validateTaskGraph([wrapped(metadata(201,200,[])),wrapped(metadata(200,null,[]))]);assert.ok(e.some(x=>x.includes("does not list this child")));});
test("rejects hierarchy cycles",()=>{const e=validateTaskGraph([wrapped(metadata(301,302,[302])),wrapped(metadata(302,301,[301]))]);assert.ok(e.some(x=>x.includes("hierarchy cycle")));});
test("rejects unsafe paths and incomplete checkpoints",()=>{const m=metadata(401,null,[],["../outside","/absolute"]);m.checkpoint.nextAction="";const e=validateTaskGraph([wrapped(m)]);assert.ok(e.some(x=>x.includes("unsafe writeSet path")));assert.ok(e.some(x=>x.includes("checkpoint requires")));});
test("rejects shared-resource collisions",()=>{const e=validateTaskGraph([wrapped(metadata(501,null,[],["src/a.ts"],["package-lock"])),wrapped(metadata(502,null,[],["src/b.ts"],["package-lock"]))]);assert.ok(e.some(x=>x.includes("shared-resource collision")));});
test("does not reserve queued work against ready work",()=>{const q=metadata(601,null,[],["src/shared.ts"]);q.readiness="queued";assert.deepEqual(validateTaskGraph([wrapped(q),wrapped(metadata(602,null,[],["src/shared.ts"]))]),[]);});
test("rejects issue number mismatch",()=>{const w=wrapped(metadata(701,null,[]));w.number=702;assert.ok(validateTaskGraph([w]).some(x=>x.includes("must match GitHub issue number")));});

test("rejects incomplete task metadata markers",()=>{const issue={number:801,body:"<!-- agent-task:v1 -->"};assert.ok(validateTaskGraph([issue]).some(e=>e.includes("markers are incomplete or duplicated")));});
test("rejects duplicate issue numbers in the captured snapshot",()=>{const item=wrapped(metadata(802,null,[]));assert.ok(validateTaskGraph([item,item]).some(e=>e.includes("duplicate issue number")));});
