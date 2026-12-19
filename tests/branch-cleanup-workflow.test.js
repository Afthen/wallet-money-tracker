"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const workflow = fs.readFileSync(
  path.join(__dirname, "../.github/workflows/delete-merged-branch.yml"),
  "utf8"
);

test("merged-branch cleanup is limited to merged same-repository PR heads", () => {
  assert.match(workflow, /^"on":$/m);
  assert.match(workflow, /pull_request:\s*\n\s+types: \[closed\]/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /pr_number:/);
  assert.match(workflow, /required: true/);
  assert.match(workflow, /github\.event\.pull_request\.merged == true/);
  assert.match(workflow, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  assert.match(workflow, /github\.actor == github\.repository_owner/);
  assert.doesNotMatch(workflow, /pull_request_target:/);
});

test("cleanup uses least privilege and protects default, protected, and reused refs", () => {
  assert.match(workflow, /contents: write/);
  assert.match(workflow, /pull-requests: read/);
  assert.doesNotMatch(workflow, /contents: read-write|secrets: write|pull-requests: write/);
  assert.match(workflow, /head_ref == "\$DEFAULT_BRANCH"/);
  assert.match(workflow, /head_ref == "\$base_ref"/);
  assert.match(workflow, /\.protected/);
  assert.match(workflow, /current_sha" != "\$head_sha"/);
  assert.match(workflow, /head_ref_encoded/);
  assert.match(workflow, /open_pr_count/);
  assert.match(workflow, /open_pr_count" != "0"/);
});

test("cleanup deletes only the exact verified head ref and never abandoned branches", () => {
  assert.match(workflow, /\.merged/);
  assert.match(workflow, /\.head\.repo\.full_name/);
  assert.match(workflow, /\.head\.sha/);
  assert.match(workflow, /gh api --method DELETE "repos\/\$GH_REPO\/git\/refs\/heads\/\$head_ref"/);
  assert.match(workflow, /already absent/);
  assert.match(workflow, /leaving it untouched/);
  assert.doesNotMatch(workflow, /schedule:|delete.*orphan|safeForOwnerCleanup/);
});
