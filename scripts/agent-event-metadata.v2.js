"use strict";
const {extractTopLevelMarkedBlock,extractMarkedContent,extractFencedCode}=require("./structured-text");
const {validateEventMetadata,validateUtcTimestamp}=require("./agent-event-metadata");
const S="<!-- agent-event:v2 -->",E="<!-- /agent-event:v2 -->",EK=["events","schemaVersion"],VK=["eventId","executionId","runId","sourceId","sourceType","taskId"],LEGACY_VK=[...VK,"occurredAt","recordedAt"];
const exact=(v,k)=>Object.keys(v).sort().join("|")===k.slice().sort().join("|");
const hasTypedEventMarker=b=>typeof b==="string"&&(b.includes(S)||b.includes(E));
function parseTypedEventEnvelope(body){
 if(typeof body!=="string")throw Error("typed event body must be a string.");
 let block;try{block=extractTopLevelMarkedBlock(body,S,E);}catch{throw Error("typed event markers are missing, incomplete, or duplicated.");}
 if(!block)throw Error("typed event markers are missing, incomplete, or duplicated.");
 const marked=extractMarkedContent(block,S,E),f=extractFencedCode(marked,"json");if(!f.ok)throw Error("typed event envelope must contain exactly one fenced JSON object.");
 let e;try{e=JSON.parse(f.content);}catch(x){throw Error("typed event envelope JSON is invalid: "+x.message);}
 if(!e||typeof e!=="object"||Array.isArray(e)||!exact(e,EK)||e.schemaVersion!==2||!Array.isArray(e.events)||e.events.length<2)throw Error("typed event envelope must contain schemaVersion 2 and issue/PR events.");
 const ids=new Set(),sources=new Set(),types=new Set(),normalizedEvents=[];let task=null,execution=null;
 for(const x of e.events){
  if(!x||typeof x!=="object"||Array.isArray(x)||(!exact(x,VK)&&!exact(x,LEGACY_VK)))throw Error("each typed event must contain exactly the required source and event fields.");
  if(x.sourceType!=="issue"&&x.sourceType!=="pull_request")throw Error("typed event sourceType must be issue or pull_request.");
  const m=typeof x.sourceId==="string"&&/^(issue|pull_request):([1-9][0-9]*)$/.exec(x.sourceId);
  if(!m||m[1]!==x.sourceType||!Number.isSafeInteger(Number(m[2])))throw Error("typed event sourceId must match its sourceType and safe positive source number.");
  const metadata={schemaVersion:2,...x};validateEventMetadata(metadata,{requireRunIdField:true});if(Object.hasOwn(x,"occurredAt")!==Object.hasOwn(x,"recordedAt"))throw Error("legacy typed events must contain both occurredAt and recordedAt.");
  if(Object.hasOwn(x,"occurredAt")){validateUtcTimestamp(x.occurredAt,"occurredAt");validateUtcTimestamp(x.recordedAt,"recordedAt");if(Date.parse(x.recordedAt)<Date.parse(x.occurredAt))throw Error("typed event recordedAt must not precede occurredAt.");}
  if(ids.has(x.eventId))throw Error("typed event eventId values must be unique.");if(sources.has(x.sourceId))throw Error("typed event source identities must be unique.");
  if(task!==null&&x.taskId!==task)throw Error("all typed events in one envelope must share taskId.");if(execution!==null&&x.executionId!==execution)throw Error("all typed events in one envelope must share executionId.");
  ids.add(x.eventId);sources.add(x.sourceId);types.add(x.sourceType);task=x.taskId;execution=x.executionId;normalizedEvents.push(x);
 }
 if(!types.has("issue")||!types.has("pull_request"))throw Error("typed event envelope must include both issue and pull_request sources.");e.events=normalizedEvents;return e;
}
function selectTypedEventMetadata(e,t,n){if(!e||!Array.isArray(e.events)||!["issue","pull_request"].includes(t))throw Error("typed event source is invalid.");n=Number(n);if(!Number.isSafeInteger(n)||n<1)throw Error("typed event source number is invalid.");const a=e.events.filter(x=>x.sourceId===t+":"+n);if(a.length!==1)throw Error("typed event envelope must contain exactly one event for "+t+":"+n+".");return a[0];}
module.exports={hasTypedEventMarker,parseTypedEventEnvelope,selectTypedEventMetadata};
