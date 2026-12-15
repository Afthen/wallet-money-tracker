const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { validateAgentRepository } = require("../scripts/validate-agent-repo");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-repo.json"), "utf8"));

test("machine-readable repository contract matches the current repository", () => {
  assert.deepEqual(validateAgentRepository(root, manifest), []);
});

test("rejects an unsupported contract schema version", () => {
  const changed = structuredClone(manifest);
  changed.schemaVersion = 2;
  assert.ok(validateAgentRepository(root, changed).some(error => error.includes("schemaVersion")));
});

test("detects stale npm command declarations", () => {
  const changed = structuredClone(manifest);
  changed.commands.e2e = "missing:e2e";
  assert.ok(validateAgentRepository(root, changed).some(error => error.includes("missing:e2e")));
});

test("detects missing or duplicated generated artifact declarations", () => {
  const missing = structuredClone(manifest);
  missing.generatedArtifacts[0].source = "src/not-a-real-source.ts";
  assert.ok(validateAgentRepository(root, missing).some(error => error.includes("src/not-a-real-source.ts")));

  const duplicated = structuredClone(manifest);
  duplicated.generatedArtifacts.push(structuredClone(duplicated.generatedArtifacts[0]));
  assert.ok(validateAgentRepository(root, duplicated).some(error => error.includes("duplicates source")));
  assert.ok(validateAgentRepository(root, duplicated).some(error => error.includes("duplicates output")));
});

test("detects generated artifact mappings that drift from TypeScript configuration", () => {
  const changed = structuredClone(manifest);
  changed.generatedArtifacts[0].output = "js/stale-output.js";
  assert.ok(validateAgentRepository(root, changed).some(error => error.includes("compilerOptions.outFile")));

  const missingSource = structuredClone(manifest);
  missingSource.generatedArtifacts[0].source = "src/other-source.ts";
  assert.ok(validateAgentRepository(root, missingSource).some(error => error.includes("not listed")));
});

test("detects verification entries that point to undeclared commands", () => {
  const changed = structuredClone(manifest);
  changed.verification[0].command = "notDeclared";
  assert.ok(validateAgentRepository(root, changed).some(error => error.includes("reference a key in commands")));
});

test("agent operating instructions discover the executable repository contract", () => {
  const instructions = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
  assert.match(instructions, /agent-repo\.json/);
  assert.match(instructions, /npm run validate:agent/);
});

test("manifest includes the current movement-form generated runtime", () => {
  assert.ok(manifest.generatedArtifacts.some(artifact =>
    artifact.source === "src/movement-form.ts" &&
    artifact.output === "js/movement-form.js" &&
    artifact.tsconfig === "tsconfig.movement-form.json"
  ));
});

test("rejects absolute and parent-traversal artifact paths", () => {
  const traversal = structuredClone(manifest);
  traversal.generatedArtifacts[0].source = "../../outside.ts";
  assert.ok(validateAgentRepository(root, traversal).some(error => error.includes("source must be a repository-relative path")));

  const absolute = structuredClone(manifest);
  absolute.generatedArtifacts[0].tsconfig = path.resolve(root, "tsconfig.build.json");
  assert.ok(validateAgentRepository(root, absolute).some(error => error.includes("tsconfig must be a repository-relative path")));
});

test("rejects unsafe, missing, and repository-only Pages assets", () => {
  const unsafe = structuredClone(manifest);
  unsafe.pages.assets.push("../outside.txt");
  assert.ok(validateAgentRepository(root, unsafe).some(error => error.includes("safe repository-relative path")));

  const forbidden = structuredClone(manifest);
  forbidden.pages.assets.push("AGENTS.md");
  assert.ok(validateAgentRepository(root, forbidden).some(error => error.includes("forbidden repository-only")));

  const missing = structuredClone(manifest);
  missing.pages.assets.push("missing/file.js");
  assert.ok(validateAgentRepository(root, missing).some(error => error.includes("file does not exist")));
});

test("rejects overlapping CI retrieval lists and duplicate deployment paths", () => {
  const overlap = structuredClone(manifest);
  overlap.ci.optionalFiles.push(overlap.ci.requiredFiles[0]);
  assert.ok(validateAgentRepository(root, overlap).some(error => error.includes("both required and optional")));

  const duplicate = structuredClone(manifest);
  duplicate.pages.assets.push(duplicate.pages.assets[0]);
  assert.ok(validateAgentRepository(root, duplicate).some(error => error.includes("contains duplicate path")));
});

test("rejects backslash paths in repository metadata", () => {
  const changed = structuredClone(manifest);
  changed.generatedArtifacts[0].source = "src\\\\outside.ts";
  assert.ok(validateAgentRepository(root, changed).some(error => error.includes("source must be a repository-relative path")));
});

test("manifest includes the strict UI controller runtime and Pages asset", () => {
  assert.ok(manifest.generatedArtifacts.some(artifact =>
    artifact.source === "src/ui-controller.ts" &&
    artifact.output === "js/ui-controller.js" &&
    artifact.tsconfig === "tsconfig.ui-controller.json"
  ));
  assert.ok(manifest.pages.assets.includes("js/ui-controller.js"));
});

test("manifest includes the strict reconciliation controller runtime and Pages asset", () => {
  assert.ok(manifest.generatedArtifacts.some(artifact =>
    artifact.source === "src/reconciliation-controller.ts" &&
    artifact.output === "js/reconciliation-controller.js" &&
    artifact.tsconfig === "tsconfig.reconciliation-controller.json"
  ));
  assert.ok(manifest.pages.assets.includes("js/reconciliation-controller.js"));
});


test("agent task graph audit is registered as a first-class verification command", () => {
  assert.equal(manifest.commands.validateAgentTasks, "validate:agent-tasks");
  assert.ok(manifest.verification.some(check => check.id === "agent-task-graph" && check.command === "validateAgentTasks"));
  assert.ok(manifest.ci.requiredFiles.includes(".github/workflows/agent-task-graph.yml"));
  assert.ok(manifest.ci.requiredFiles.includes("scripts/validate-agent-task-graph.js"));
});


test("deterministic UI quality gates are registered as a first-class verification command", () => {
  assert.equal(manifest.commands.uiQuality, "ui-quality");
  assert.ok(manifest.verification.some(check => check.id === "deterministic-ui-quality" && check.command === "uiQuality"));
  for (const file of [
    ".github/workflows/ui-quality.yml",
    "scripts/ui-quality/accessibility.js",
    "scripts/ui-quality/geometry.js",
    "scripts/ui-quality/visual.js",
    "scripts/ui-quality/lighthouse.js",
    "tests/ui-quality/visual-baseline.json"
  ]) assert.ok(manifest.ci.requiredFiles.includes(file), file);
});

test("pull-request audits use trusted default-branch validators without executing PR code", () => {
  const taskGraph = fs.readFileSync(path.join(root, ".github/workflows/agent-task-graph.yml"), "utf8");
  const branchLifecycle = fs.readFileSync(path.join(root, ".github/workflows/branch-lifecycle-audit.yml"), "utf8");
  for (const workflow of [taskGraph, branchLifecycle]) {
    assert.ok(workflow.includes("  pull_request_target:\\n"));
    assert.equal(workflow.includes("\\n  pull_request:\\n"), false);
    assert.ok(workflow.includes("ref: ${{ github.event.repository.default_branch }}"));
    assert.ok(workflow.includes("contents: read"));
    assert.ok(workflow.includes("issues: read"));
    assert.ok(workflow.includes("pull-requests: read"));
  }
  assert.equal(taskGraph.includes("ref: ${{ github.sha }}"), false);
  assert.equal(branchLifecycle.includes("git checkout --detach \"$GITHUB_SHA\""), false);
  assert.equal(branchLifecycle.includes("refs/pull/{0}/merge"), false);
  assert.equal(branchLifecycle.includes("refs/pull/{0}/head"), false);
});

test("branch lifecycle audit is registered as a first-class verification command", () => {
  assert.equal(manifest.commands.auditBranches, "audit:branches");
  assert.ok(manifest.verification.some(check => check.id === "branch-lifecycle" && check.command === "auditBranches"));
  assert.ok(manifest.ci.requiredFiles.includes(".github/workflows/branch-lifecycle-audit.yml"));
  assert.ok(manifest.ci.requiredFiles.includes("scripts/branch-lifecycle-report.js"));
});


test("portable backup controller is absent from the shipped runtime and CI contract", () => {
  assert.equal(manifest.generatedArtifacts.some(artifact => artifact.source === "src/backup-controller.ts"), false);
  assert.equal(manifest.pages.assets.includes("js/backup-controller.js"), false);
  for (const file of ["src/backup-controller.ts", "js/backup-controller.js", "tests/backup-controller.test.js", "tests/backup-format.test.js", "scripts/benchmark-backup-format.js"]) {
    assert.equal(manifest.ci.requiredFiles.includes(file), false, file);
  }
});


test("canonical CI contract requires the lockfile and has no legacy branch installer", () => {
  assert.ok(manifest.ci.requiredFiles.includes("package-lock.json"));
  assert.equal(manifest.ci.optionalFiles.includes("package-lock.json"), false);
  assert.equal(manifest.ci.requiredFiles.includes("scripts/ci-install-dependencies.sh"), false);
});


test("visual baseline candidate validator accepts only the exact declared source lineage", () => {
  const { validateCandidateRequest, isFullGitSha } = require("../scripts/ui-quality/validate-baseline-candidate");
  const sourceSha = "a".repeat(40);
  const prHeadSha = "b".repeat(40);
  const valid = {
    request: {
      schemaVersion: 1,
      issue: 248,
      pullRequest: 365,
      sourceBranch: "ux/248-partition-columns-blue-dark-theme",
      sourceSha,
      prHeadSha
    },
    branch: "ui-baseline-candidate/248-" + sourceSha.slice(0, 12),
    sourceSha,
    prHeadSha,
    workflowChanges: [".github/workflows/ui-quality.yml"],
    changedFiles: [".github/ui-baseline-candidate.json"],
    subject: "ui-baseline-candidate: #248 exact visual capture"
  };

  assert.deepEqual(validateCandidateRequest(valid), []);
  assert.equal(isFullGitSha("c".repeat(40)), true);
  assert.equal(isFullGitSha("C".repeat(40)), false);
  assert.equal(isFullGitSha("g".repeat(40)), false);
  assert.equal(isFullGitSha("d".repeat(64)), true);

  const invalidCases = [
    ["missing request key", input => { delete input.request.sourceBranch; }],
    ["unexpected request key", input => { input.request.extra = true; }],
    ["wrong issue", input => { input.request.issue = 999; }],
    ["wrong PR", input => { input.request.pullRequest = 364; }],
    ["wrong source branch", input => { input.request.sourceBranch = "main"; }],
    ["malformed source SHA", input => { input.request.sourceSha = "not-a-sha"; }],
    ["wrong parent SHA", input => { input.sourceSha = "e".repeat(40); }],
    ["wrong grandparent SHA", input => { input.prHeadSha = "f".repeat(40); }],
    ["extra preparation path", input => { input.workflowChanges.push("README.md"); }],
    ["mismatched candidate branch", input => { input.branch = "ui-baseline-candidate/248-wrong"; }],
    ["extra candidate commit path", input => { input.changedFiles.push("README.md"); }],
    ["wrong candidate commit marker", input => { input.subject = "ordinary commit"; }]
  ];

  for (const [name, mutate] of invalidCases) {
    const candidate = structuredClone(valid);
    mutate(candidate);
    assert.notDeepEqual(validateCandidateRequest(candidate), [], name);
  }
});
