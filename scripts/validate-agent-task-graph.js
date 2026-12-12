"use strict";
const fs = require("node:fs");
const path = require("node:path");
const START = "<!-- agent-task:v1 -->", END = "<!-- /agent-task:v1 -->";
const RESERVING_STATES = new Set(["ready", "active", "blocked"]);
function metadataFromIssue(issue) {
  const body = typeof issue.body === "string" ? issue.body : "";
  const start = body.indexOf(START), end = body.indexOf(END);
  if (start < 0 && end < 0) return null;
  if (start < 0 || end < 0 || end < start || body.indexOf(START, start + START.length) >= 0 || body.indexOf(END, end + END.length) >= 0) throw new Error("issue #" + issue.number + ": task metadata markers are incomplete or duplicated");
  const block = body.slice(start + START.length, end), fence = String.fromCharCode(96).repeat(3);
  const match = block.match(new RegExp(fence + "json\\s*([\\s\\S]*?)" + fence, "i"));
  if (!match) throw new Error("issue #" + issue.number + ": metadata marker must contain a fenced JSON block");
  try { return JSON.parse(match[1]); } catch (error) { throw new Error("issue #" + issue.number + ": invalid task JSON: " + error.message); }
}
function safeWritePath(value) {
  if (typeof value !== "string" || !value || value.includes(String.fromCharCode(92)) || value.startsWith("/")) return false;
  const path = value.endsWith("/") ? value.slice(0, -1) : value;
  return !!path && path.split("/").every(part => part && part !== "." && part !== "..");
}
function pathsOverlap(left, right) {
  const trim = value => { let result = value; while (result.endsWith("/")) result = result.slice(0, -1); return result.toLocaleLowerCase("en-US"); };
  const a = trim(left), b = trim(right);
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}
function validateTaskGraph(issues) {
  const errors = [];
  if (!Array.isArray(issues)) return ["issue snapshot must be an array"];
  const nodes = new Map();
  for (const issue of issues) {
    if (!issue || !Number.isInteger(issue.number) || issue.number < 1) { errors.push("each issue must have a positive integer number"); continue; }
    if (nodes.has(issue.number)) { errors.push("duplicate issue number in snapshot: #" + issue.number); continue; }
    let metadata;
    try { metadata = metadataFromIssue(issue); } catch (error) { errors.push(error.message); continue; }
    if (metadata === null) continue;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) { errors.push("issue #" + issue.number + ": task metadata must be an object"); continue; }
    if (metadata.schemaVersion !== 1) errors.push("issue #" + issue.number + ": schemaVersion must be 1");
    if (metadata.issue !== issue.number) errors.push("issue #" + issue.number + ": metadata issue must match GitHub issue number");
    if (!(metadata.parent === null || (Number.isInteger(metadata.parent) && metadata.parent > 0))) errors.push("issue #" + issue.number + ": parent must be null or a positive issue number");
    for (const field of ["children", "dependencies", "writeSet", "sharedResources", "blockers"]) if (!Array.isArray(metadata[field])) errors.push("issue #" + issue.number + ": " + field + " must be an array");
    for (const field of ["children", "dependencies"]) if (Array.isArray(metadata[field])) {
      if (new Set(metadata[field]).size !== metadata[field].length) errors.push("issue #" + issue.number + ": " + field + " contains duplicates");
      if (metadata[field].some(value => !Number.isInteger(value) || value < 1)) errors.push("issue #" + issue.number + ": " + field + " must contain positive issue numbers");
    }
    for (const path of Array.isArray(metadata.writeSet) ? metadata.writeSet : []) if (!safeWritePath(path)) errors.push("issue #" + issue.number + ": unsafe writeSet path " + String(path));
    for (const resource of Array.isArray(metadata.sharedResources) ? metadata.sharedResources : []) if (typeof resource !== "string" || !resource.trim()) errors.push("issue #" + issue.number + ": sharedResources must contain non-empty strings");
    for (const blocker of Array.isArray(metadata.blockers) ? metadata.blockers : []) if (typeof blocker !== "string") errors.push("issue #" + issue.number + ": blockers must contain strings");
    if (!["ready", "active", "queued", "blocked"].includes(metadata.readiness)) errors.push("issue #" + issue.number + ": invalid readiness state");
    if (metadata.readiness === "blocked" && (!Array.isArray(metadata.blockers) || metadata.blockers.length === 0)) errors.push("issue #" + issue.number + ": blocked readiness requires at least one blocker");
    if (!metadata.checkpoint || typeof metadata.checkpoint !== "object" || ["state", "branch", "base", "nextAction"].some(key => typeof metadata.checkpoint[key] !== "string" || !metadata.checkpoint[key].trim()) || (typeof metadata.checkpoint?.base === "string" && metadata.checkpoint.base.length < 7)) errors.push("issue #" + issue.number + ": checkpoint requires state, branch, base (at least 7 characters), and nextAction");
    nodes.set(issue.number, { issue, metadata });
  }
  for (const [number, node] of nodes) {
    const parent = node.metadata.parent, children = node.metadata.children;
    if (parent !== null) { const p = nodes.get(parent); if (!p) errors.push("issue #" + number + ": parent #" + parent + " is not in the tracked issue graph"); else if (!Array.isArray(p.metadata.children) || !p.metadata.children.includes(number)) errors.push("issue #" + number + ": parent #" + parent + " does not list this child"); }
    for (const child of Array.isArray(children) ? children : []) { const c = nodes.get(child); if (!c) errors.push("issue #" + number + ": child #" + child + " is not in the tracked issue graph"); else if (c.metadata.parent !== number) errors.push("issue #" + number + ": child #" + child + " does not point back to this parent"); }
  }
  const visiting = new Set(), visited = new Set();
  function visit(number, trail) { if (visiting.has(number)) { errors.push("issue hierarchy cycle: " + [...trail, number].map(x => "#" + x).join(" -> ")); return; } if (visited.has(number)) return; visiting.add(number); const node = nodes.get(number); for (const child of node && Array.isArray(node.metadata.children) ? node.metadata.children : []) if (nodes.has(child)) visit(child, [...trail, number]); visiting.delete(number); visited.add(number); }
  for (const number of nodes.keys()) visit(number, []);
  const reserving = [...nodes.entries()].filter(([, node]) => node.issue.state !== "closed" && RESERVING_STATES.has(node.metadata.readiness));
  for (let i = 0; i < reserving.length; i++) for (let j = i + 1; j < reserving.length; j++) {
    const [leftId, left] = reserving[i], [rightId, right] = reserving[j];
    const lp = Array.isArray(left.metadata.writeSet) ? left.metadata.writeSet : [], rp = Array.isArray(right.metadata.writeSet) ? right.metadata.writeSet : [];
    for (const a of lp) for (const b of rp) if (safeWritePath(a) && safeWritePath(b) && pathsOverlap(a, b)) errors.push("write-set collision between issues #" + leftId + " and #" + rightId + ": " + a + " <> " + b);
    const ls = Array.isArray(left.metadata.sharedResources) ? left.metadata.sharedResources : [], rs = Array.isArray(right.metadata.sharedResources) ? right.metadata.sharedResources : [];
    for (const a of ls) for (const b of rs) if (typeof a === "string" && a && a === b) errors.push("shared-resource collision between issues #" + leftId + " and #" + rightId + ": " + a);
  }
  return errors;
}
function buildTaskQueue(issues) {
  const errors = validateTaskGraph(issues);
  const allIssues = new Map((Array.isArray(issues) ? issues : []).filter(issue => issue && Number.isInteger(issue.number)).map(issue => [issue.number, issue]));
  const readyCandidates = [], deferredCandidates = [];
  for (const issue of Array.isArray(issues) ? issues : []) {
    let metadata;
    try { metadata = metadataFromIssue(issue); } catch { continue; }
    if (!metadata || issue.state === "closed" || (Array.isArray(metadata.children) && metadata.children.length > 0)) continue;
    const reasons = [];
    if (metadata.readiness !== "ready") reasons.push("readiness is " + metadata.readiness);
    for (const blocker of Array.isArray(metadata.blockers) ? metadata.blockers : []) reasons.push("blocker: " + blocker);
    for (const dependency of Array.isArray(metadata.dependencies) ? metadata.dependencies : []) {
      const dependencyIssue = allIssues.get(dependency);
      if (!dependencyIssue) reasons.push("dependency #" + dependency + " is missing from the issue snapshot");
      else if (dependencyIssue.state !== "closed") reasons.push("dependency #" + dependency + " is " + dependencyIssue.state);
    }
    if (errors.length) reasons.push("task graph validation failed; resolve graph diagnostics first");
    const candidate = { issue: issue.number, title: issue.title || "", writeSet: Array.isArray(metadata.writeSet) ? metadata.writeSet : [] };
    if (reasons.length === 0) readyCandidates.push(candidate);
    else deferredCandidates.push({ ...candidate, reasons });
  }
  readyCandidates.sort((a, b) => a.issue - b.issue);
  deferredCandidates.sort((a, b) => a.issue - b.issue);
  return { readyCandidates, deferredCandidates };
}
function main() {
  const file = process.argv[2] || path.join(__dirname, "../tests/fixtures/agent-task-graph/valid-disjoint.json");
  
  let issues;
  try { issues = JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { process.stderr.write(JSON.stringify({ ok: false, errors: ["cannot read issue snapshot: " + error.message] }) + String.fromCharCode(10)); process.exitCode = 2; return; }
  const errors = validateTaskGraph(issues);
  const trackedIssues = Array.isArray(issues) ? issues.filter(issue => { try { return metadataFromIssue(issue) !== null; } catch { return true; } }).length : 0;
  const queue = buildTaskQueue(issues);
  process.stdout.write(JSON.stringify({ ok: errors.length === 0, trackedIssues, readyCandidates: queue.readyCandidates, deferredCandidates: queue.deferredCandidates, errors }) + String.fromCharCode(10));
  if (errors.length) process.exitCode = 1;
}
if (require.main === module) main();
module.exports = { metadataFromIssue, pathsOverlap, validateTaskGraph, buildTaskQueue };
