"use strict";

const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const REQUEST_PATH = ".github/ui-baseline-candidate.json";
const WORKFLOW_PATH = ".github/workflows/ui-quality.yml";
const SOURCE_BRANCH = "ux/248-partition-columns-blue-dark-theme";
const CANDIDATE_PREFIX = "ui-baseline-candidate/248-";
const EXPECTED_REQUEST_KEYS = [
  "issue",
  "prHeadSha",
  "pullRequest",
  "schemaVersion",
  "sourceBranch",
  "sourceSha"
];

function isFullGitSha(value) {
  if (typeof value !== "string" || (value.length !== 40 && value.length !== 64)) return false;
  for (const character of value) {
    const isDigit = character >= "0" && character <= "9";
    const isLowerHex = character >= "a" && character <= "f";
    if (!isDigit && !isLowerHex) return false;
  }
  return true;
}

function sameStrings(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  const left = [...actual].sort();
  const right = [...expected].sort();
  return left.every((value, index) => value === right[index]);
}

function validateCandidateRequest(input) {
  const errors = [];
  const request = input && input.request;

  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return ["Candidate request must be a JSON object."];
  }

  const keys = Object.keys(request).sort();
  if (!sameStrings(keys, EXPECTED_REQUEST_KEYS)) {
    errors.push("Candidate request has unexpected or missing fields.");
  }

  if (request.schemaVersion !== 1 || request.issue !== 248 || request.pullRequest !== 365) {
    errors.push("Candidate request identity is invalid.");
  }
  if (request.sourceBranch !== SOURCE_BRANCH) {
    errors.push("Candidate source branch is invalid.");
  }
  if (!isFullGitSha(request.sourceSha) || request.sourceSha !== input.sourceSha) {
    errors.push("Candidate source SHA does not match the exact parent commit.");
  }
  if (!isFullGitSha(request.prHeadSha) || request.prHeadSha !== input.prHeadSha) {
    errors.push("Candidate PR head does not match the exact grandparent commit.");
  }
  if (!sameStrings(input.workflowChanges, [WORKFLOW_PATH])) {
    errors.push("Candidate preparation may change only the UI-quality workflow.");
  }
  const expectedBranch = CANDIDATE_PREFIX + String(request.sourceSha || "").slice(0, 12);
  if (input.branch !== expectedBranch) {
    errors.push("Candidate branch name does not match the declared source SHA.");
  }
  if (!sameStrings(input.changedFiles, [REQUEST_PATH])) {
    errors.push("Candidate commit may change only the request file.");
  }
  if (typeof input.subject !== "string" || !input.subject.startsWith("ui-baseline-candidate: #248")) {
    errors.push("Candidate commit subject is missing its explicit marker.");
  }

  return errors;
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function main() {
  let request;
  try {
    request = JSON.parse(fs.readFileSync(REQUEST_PATH, "utf8"));
  } catch (error) {
    process.stderr.write("Candidate request is missing or is not valid JSON: " + error.message + "\n");
    process.exitCode = 1;
    return;
  }

  const sourceSha = git(["rev-parse", "HEAD^"]);
  const prHeadSha = git(["rev-parse", "HEAD^^"]);
  const workflowChanges = git(["diff", "--name-only", prHeadSha, sourceSha]).split("\n").filter(Boolean);
  const changedFiles = git(["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"]).split("\n").filter(Boolean);
  const subject = git(["show", "-s", "--format=%s", "HEAD"]);
  const input = {
    request,
    branch: process.env.CANDIDATE_BRANCH || "",
    sourceSha,
    prHeadSha,
    workflowChanges,
    changedFiles,
    subject
  };
  const errors = validateCandidateRequest(input);
  if (errors.length > 0) {
    for (const error of errors) process.stderr.write(error + "\n");
    process.exitCode = 1;
    return;
  }

  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) fs.appendFileSync(outputPath, "source_sha=" + sourceSha + "\nupdate_baselines=1\n");
  process.stdout.write("Validated visual baseline candidate request for source " + sourceSha + ".\n");
}

module.exports = { isFullGitSha, validateCandidateRequest };

if (require.main === module) main();
