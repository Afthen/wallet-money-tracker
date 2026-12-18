"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const reservationRegistry = require("./agent-reservation-registry");

const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const FORBIDDEN = /^(?:\.github\/|AGENTS(?:\.index)?\.json$|CORE_RULES\.md$|agent-repo\.json$|\.env(?:\/|$))/;

function fail(message) { throw new Error(message); }
function exactSha(value, label) {
  if (typeof value !== "string" || !SHA.test(value)) fail(label + " must be an exact commit SHA.");
  return value.toLowerCase();
}
function normalizePaths(values, label) {
  if (!Array.isArray(values) || values.length === 0) fail(label + " must be a non-empty array.");
  const paths = values.map(value => {
    if (typeof value !== "string" || !value || value.length > 240 || value !== value.trim() || value.startsWith("/") ||
        value.includes("\\") || /[\\x00-\\x1f\\x7f]/.test(value) ||
        value.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git") ||
        path.posix.normalize(value) !== value)
      fail(label + " contains an invalid repository-relative path.");
    return value;
  });
  if (new Set(paths).size !== paths.length) fail(label + " contains duplicate paths.");
  return paths.sort();
}
function normalizeResources(values, label) {
  if (!Array.isArray(values) || values.some(value => typeof value !== "string" || !value || value.length > 240 || value !== value.trim() || /[\\x00-\\x1f\\x7f]/.test(value))) fail(label + " must be a canonical string array.");
  const sorted = [...new Set(values)].sort();
  if (sorted.length !== values.length) fail(label + " contains duplicate resources.");
  return sorted;
}
function overlaps(a, b) {
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}
function assertReservedPaths(actualPaths, reservedPaths) {
  const actual = normalizePaths(actualPaths, "actualPaths");
  const reserved = normalizePaths(reservedPaths, "reservedPaths");
  for (const path of actual) {
    if (FORBIDDEN.test(path)) fail("candidate modifies a protected control-plane path: " + path);
    if (!reserved.some(item => path === item || path.startsWith(item + "/"))) fail("candidate path is outside the durable reservation: " + path);
  }
  return actual;
}
function validateRequest(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("controller request must be an object.");
  const required = ["taskId", "reservationId", "fencingToken", "checkpointSha", "sourceSha", "expectedMainSha", "candidateSha", "writeSet", "sharedResources"];
  for (const key of required) if (!(key in input)) fail("controller request is missing " + key + ".");
  if (typeof input.taskId !== "string" || !/^issue-[1-9][0-9]*$/.test(input.taskId)) fail("taskId must identify a DAG issue.");
  if (typeof input.reservationId !== "string" || !/^reservation-[a-f0-9]{32}$/.test(input.reservationId)) fail("reservationId is invalid.");
  if (!Number.isSafeInteger(input.fencingToken) || input.fencingToken < 1) fail("fencingToken must be a positive safe integer.");
  return {
    taskId: input.taskId,
    reservationId: input.reservationId,
    fencingToken: input.fencingToken,
    checkpointSha: exactSha(input.checkpointSha, "checkpointSha"),
    sourceSha: exactSha(input.sourceSha, "sourceSha"),
    expectedMainSha: exactSha(input.expectedMainSha, "expectedMainSha"),
    candidateSha: exactSha(input.candidateSha, "candidateSha"),
    writeSet: normalizePaths(input.writeSet, "writeSet"),
    sharedResources: normalizeResources(input.sharedResources, "sharedResources")
  };
}
function validateLiveReservation(request, registry, task) {
  try { reservationRegistry.validateRegistry(registry); } catch (error) { fail("durable reservation registry is invalid: " + error.message); }
  const matches = registry.reservations.filter(item => item.reservationId === request.reservationId);
  if (matches.length !== 1) fail("exactly one active reservation must match reservationId.");
  const reservation = matches[0];
  if (reservation.status !== "active" || reservation.taskId !== request.taskId ||
      reservation.fencingToken !== request.fencingToken || reservation.sourceSha !== request.sourceSha ||
      reservation.checkpoint?.checkpointSha !== request.checkpointSha ||
      reservation.targetBranchSha !== request.expectedMainSha ||
      reservation.ownerId !== task.ownerId || reservation.branch !== task.branch)
    fail("live task metadata and durable reservation do not match the controller request.");
  const declared = normalizePaths(task.writeSet, "task.writeSet");
  const reserved = normalizePaths(reservation.writeSet, "reservation.writeSet");
  const requested = normalizePaths(request.writeSet, "request.writeSet");
  const taskResources = normalizeResources(task.sharedResources || [], "task.sharedResources");
  const reservedResources = normalizeResources(reservation.sharedResources || [], "reservation.sharedResources");
  const requestedResources = normalizeResources(request.sharedResources, "request.sharedResources");
  if (task.ownerId !== reservation.ownerId ||
      JSON.stringify(declared) !== JSON.stringify(reserved) ||
      JSON.stringify(requested) !== JSON.stringify(reserved) ||
      JSON.stringify(taskResources) !== JSON.stringify(reservedResources) ||
      JSON.stringify(requestedResources) !== JSON.stringify(reservedResources))
    fail("task metadata, controller request, and durable reservation must bind the exact same complete write set and shared resources.");
  return reservation;
}
function validateChecks(checks, candidateSha, requiredNames) {
  if (!Array.isArray(checks) || !Array.isArray(requiredNames) || !requiredNames.length) fail("required exact-head checks are missing.");
  const successful = new Set(checks.filter(check => check.head_sha === candidateSha && check.status === "completed" && check.conclusion === "success").map(check => check.name));
  const missing = requiredNames.filter(name => !successful.has(name));
  if (missing.length) fail("candidate lacks successful exact-head checks: " + missing.join(", "));
  return true;
}
function validateCandidate({ request: rawRequest, registry, task, changedPaths, checks, requiredChecks, isAncestor, mainSha }) {
  const request = validateRequest(rawRequest);
  validateLiveReservation(request, registry, task);
  if (exactSha(mainSha, "live main SHA") !== request.expectedMainSha) fail("main moved after candidate preparation; rebuild against the current main SHA.");
  if (typeof isAncestor !== "function" || !isAncestor(request.expectedMainSha, request.candidateSha)) fail("candidate must be a descendant of the exact expected main SHA.");
  const paths = assertReservedPaths(changedPaths, request.writeSet);
  validateChecks(checks, request.candidateSha, requiredChecks);
  return { request, changedPaths: paths, checkpoint: { sourceSha: request.sourceSha, expectedCheckpointSha: request.checkpointSha, checkpointSha: request.candidateSha } };
}
module.exports = { validateRequest, validateLiveReservation, validateChecks, assertReservedPaths, validateCandidate, overlaps, normalizeResources };
