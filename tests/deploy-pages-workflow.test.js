"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const workflowPath = ".github/workflows/deploy-pages.yml";

test("every main SHA receives a manifest-derived terminal release decision", () => {
  const workflow = fs.readFileSync(path.join(root, workflowPath), "utf8");
  const push = workflow.match(/^  push:\n(.*?)(?=^  workflow_dispatch:|^permissions:)/ms);
  assert.ok(push, "main push trigger must be declared");
  assert.match(push[1], /branches:\s*\[main\]/);
  assert.doesNotMatch(push[1], /^\s+paths:/m, "main pushes must not be silently excluded by a duplicated path filter");
  assert.match(workflow, /^  workflow_dispatch:\s*$/m, "manual release decision must remain available");
  assert.match(workflow, /release-decision:/);
  assert.match(workflow, /node scripts\/pages-release-decision\.js/);
  assert.match(workflow, /pages-release-decision-\$\{\{ github\.sha \}\}/);
  assert.match(workflow, /needs\.release-decision\.outputs\.decision == 'deploy'/);
  assert.match(workflow, /verified-no-deploy/);
  assert.match(workflow, /superseded/);
  assert.match(workflow, /pages-release-terminal-/);
  assert.match(workflow, /if: always\(\) && needs\.release-decision\.result != 'skipped'/);
});

test("Pages build and production promotion are separated by an exact-main freshness gate", () => {
  const workflow = fs.readFileSync(path.join(root, workflowPath), "utf8");
  assert.match(workflow, /  build:\n/);
  assert.match(workflow, /node scripts\/pages-release-provenance\.js prepare/);
  assert.match(workflow, /  predeploy:\n/);
  assert.match(workflow, /git fetch origin main --quiet/);
  assert.match(workflow, /latest_main_sha/);
  assert.match(workflow, /deploy_allowed/);
  assert.match(workflow, /  deploy:\n/);
  assert.match(workflow, /needs: \[build, predeploy\]/);
  assert.match(workflow, /if: needs\.predeploy\.outputs\.deploy_allowed == 'true'/);
  assert.match(workflow, /group: github-pages-production/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /Revalidate exact main head after acquiring production serialization/);
  assert.match(workflow, /steps\\.final_freshness\\.outputs\\.deploy_allowed == 'true'/);
  assert.match(workflow, /id: superseded_result/);
  assert.match(workflow, /environment:\n      name: github-pages/);
});

test("Pages upload, deploy, and provenance share one immutable run-attempt identity", () => {
  const workflow = fs.readFileSync(path.join(root, workflowPath), "utf8");
  const identity = "github-pages-\u0024{{ github.run_id }}-\u0024{{ github.run_attempt }}";
  assert.ok(workflow.includes("PAGES_ARTIFACT_NAME: " + identity), "release identity must name the exact run attempt");
  assert.ok(workflow.includes("name: " + identity), "Pages upload must use the exact run-attempt name");
  assert.ok(workflow.includes("artifact_name: \u0024{{ needs.build.outputs.artifact_name }}"),
    "deploy action must select the exact build artifact");
  assert.match(workflow, /artifact_id: \$\{\{ steps\.upload_pages\.outputs\.artifact_id \}\}/);
  assert.match(workflow, /PAGES_ARTIFACT_ID: \$\{\{ needs\.build\.outputs\.artifact_id \}\}/);
  assert.match(workflow, /PAGES_EXPECTED_RELEASE_BASE64:/);
  assert.match(workflow, /node scripts\/pages-release-provenance\.js verify/);
  assert.match(workflow, /pages-release-provenance-\$\{\{ github\.sha \}\}/);
  assert.match(workflow, /retention-days: 90/);
  assert.equal((workflow.match(/uses: actions\/upload-pages-artifact@/g) || []).length, 1);
  assert.equal((workflow.match(/uses: actions\/deploy-pages@/g) || []).length, 1);
});

test("release verification does not broaden repository permissions or add a second deploy workflow", () => {
  const workflow = fs.readFileSync(path.join(root, workflowPath), "utf8");
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.match(workflow, /permissions:\n      contents: read\n      pages: write\n      id-token: write/);
  assert.doesNotMatch(workflow, /actions:\s*write|deployments:\s*write/);
  const workflowsDirectory = path.join(root, ".github", "workflows");
  const deployWorkflows = fs.readdirSync(workflowsDirectory)
    .filter(name => /deploy.*pages|pages.*deploy/i.test(name));
  assert.deepEqual(deployWorkflows, ["deploy-pages.yml"]);
});
