const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const pagesBuilder = path.join(__dirname, "..", "scripts", "build-pages-site.js");

test("builds an allowlisted Pages artifact without publishing repository-only files", () => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-pages-test-"));
  const outputDirectory = path.join(temporaryRoot, "site");
  const repositoryRoot = path.join(__dirname, "..");
  try {
    const result = spawnSync(process.execPath, [pagesBuilder, outputDirectory], {
      cwd: repositoryRoot,
      encoding: "utf8"
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);

    const actualFiles = [];
    const collectFiles = (directory, prefix = "") => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const relativePath = path.posix.join(prefix, entry.name);
        if (entry.isDirectory()) collectFiles(path.join(directory, entry.name), relativePath);
        else actualFiles.push(relativePath);
      }
    };
    collectFiles(outputDirectory);

    const repositoryManifest = JSON.parse(fs.readFileSync(path.join(repositoryRoot, "agent-repo.json"), "utf8"));
    const expectedFiles = [...repositoryManifest.pages.assets].sort();
    assert.deepEqual(actualFiles.sort(), expectedFiles);

    for (const relativePath of expectedFiles) {
      assert.deepEqual(
        fs.readFileSync(path.join(outputDirectory, relativePath)),
        fs.readFileSync(path.join(repositoryRoot, relativePath)),
        "Published asset differs from source: " + relativePath
      );
    }

    assert.equal(fs.existsSync(path.join(outputDirectory, "existing-google-sheets-wallet-money-tracker-formula.txt")), false);
    assert.equal(fs.existsSync(path.join(outputDirectory, "tests")), false);
    assert.equal(fs.existsSync(path.join(outputDirectory, "src")), false);
    assert.equal(fs.existsSync(path.join(outputDirectory, "AGENTS.md")), false);

    const manifest = JSON.parse(fs.readFileSync(path.join(outputDirectory, "manifest.json"), "utf8"));
    assert.equal(manifest.start_url, "./");
    assert.equal(manifest.scope, "./");
    assert.equal(manifest.id, "./");
    assert.ok(fs.readFileSync(path.join(outputDirectory, "index.html"), "utf8").includes('href="./css/app.css"'));
    assert.match(fs.readFileSync(path.join(outputDirectory, "service-worker.js"), "utf8"), /"\.\/index\.html"/);
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test("CI manifest declares the service-worker TypeScript inputs and output", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const file of ["tsconfig.service-worker.json", "src/service-worker.ts", "service-worker.js"]) {
    assert.ok(manifest.ci.optionalFiles.includes(file), file);
  }
});

test("CI and Pages workflows use exact checkout and preserve the Pages manifest allowlist", () => {
  const regression = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  const deployment = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "deploy-pages.yml"), "utf8");
  assert.ok(regression.includes("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"));
  assert.ok(regression.includes("ref: ${{ github.sha }}"));
  assert.equal(regression.includes("refs/pull/{0}/merge"), false);
  assert.equal(regression.includes('git checkout --detach "$GITHUB_SHA"'), false);
  assert.ok(regression.includes("'package-lock.json'"));
  assert.ok(regression.includes("run: npm ci"));
  assert.doesNotMatch(regression, /app-foundation|ci-install-dependencies\\.sh/);
  assert.doesNotMatch(regression, /repos\.getContent/);
  assert.ok(deployment.includes("actions/checkout@11d5960a326750d5838078e36cf38b85af677262"));
  assert.ok(deployment.includes('git checkout --detach "$GITHUB_SHA"'));
  assert.doesNotMatch(deployment, /repos\.getContent/);
  assert.doesNotMatch(deployment, /actions\/configure-pages@v5/);
  assert.ok(deployment.includes("actions/upload-pages-artifact@56afc609e74202658d3ffba0e8f6dda462b719fa"));
  assert.ok(deployment.includes("actions/deploy-pages@d6db90164ac5ed86f2b6aed7e0febac5b3c0c03e"));
  const build = fs.readFileSync(path.join(__dirname, "..", "scripts", "build-pages-site.js"), "utf8");
  assert.match(build, /manifest\.pages/);
  assert.match(build, /manifest\.pages/);
  assert.match(build, /manifest\.pages && manifest\.pages\.assets/);
});

test("CI manifest declares the TypeScript view inputs and output", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const file of ["tsconfig.view.json", "src/view.ts", "js/view.js"]) {
    assert.ok(manifest.ci.optionalFiles.includes(file), file);
  }
});

test("Pages asset allowlist includes all generated TypeScript browser outputs", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const artifact of manifest.generatedArtifacts) {
    assert.ok(manifest.pages.assets.includes(artifact.output), artifact.output);
  }
});

test("CI manifest declares the TypeScript movement-form inputs and output", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const file of ["tsconfig.movement-form.json", "src/movement-form.ts", "js/movement-form.js"]) {
    assert.ok(manifest.ci.optionalFiles.includes(file), file);
  }
});

test("Pages allowlist includes the TypeScript movement-form runtime", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  assert.ok(manifest.pages.assets.includes("js/movement-form.js"));
});

test("Pages allowlist excludes repository-only and private reference files", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const forbidden of ["AGENTS.md", "CORE_RULES.md", "agent-repo.json", "README.md", "existing-google-sheets-wallet-money-tracker-formula.txt"]) {
    assert.equal(manifest.pages.assets.includes(forbidden), false, forbidden);
  }
  assert.equal(manifest.pages.assets.some(file => file.startsWith("src/") || file.startsWith("tests/") || file.startsWith(".github/")), false);
});



test("regression workflow requires the canonical lockfile and npm ci on every supported event", () => {
  const regression = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  assert.ok(regression.includes("run: npm ci"));
  assert.doesNotMatch(regression, /app-foundation|ci-install-dependencies\.sh/);
});


test("Playwright browser caches are keyed by the full Chromium and Firefox set", () => {
  const regression = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  const workspace = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "agent-workspace.yml"), "utf8");
  assert.ok(regression.includes("playwright-${{ runner.os }}-chromium-firefox-${{ hashFiles('package-lock.json') }}"));
  assert.ok(regression.includes("run: npx playwright install chromium firefox"));
  assert.ok(workspace.includes("agent-workspace-playwright-${{ runner.os }}-chromium-firefox-${{ hashFiles('workspace/package-lock.json') }}"));
  assert.ok(workspace.includes("agent-workspace-playwright-${{ runner.os }}-chromium-firefox-"));
  assert.doesNotMatch(workspace, /agent-workspace-playwright-\$\{\{ runner\.os \}\}-\n/);
});

test("Firefox E2E server cleanup runs even when browser launch fails", () => {
  const browserE2E = fs.readFileSync(path.join(__dirname, "..", "tests", "browser.e2e.js"), "utf8");
  const partitionE2E = fs.readFileSync(path.join(__dirname, "..", "tests", "partition-management.e2e.js"), "utf8");
  assert.ok(browserE2E.includes("let browser;"));
  assert.ok(browserE2E.includes("if (context) cleanup.push(context.close());"));
  assert.ok(browserE2E.includes("const cleanupResults = await Promise.allSettled(cleanup);"));
  assert.ok(browserE2E.includes("if (browser) await browser.close();"));
  assert.ok(browserE2E.indexOf("await Promise.allSettled(cleanup)") < browserE2E.indexOf("if (browser) await browser.close();"));
  assert.ok(browserE2E.includes("server.close(error => error ? reject(error) : resolve())"));
  assert.ok(partitionE2E.includes("if (browser) await browser.close();"));
  assert.ok(partitionE2E.includes("server.close(error => error ? reject(error) : resolve())"));
});

test("UI quality tool installer pins the published netmask release", () => {
  const installer = fs.readFileSync(path.join(__dirname, "../scripts/ui-quality/install-tools.js"), "utf8");
  assert.ok(installer.includes("\"netmask@2.1.2\""));
  assert.equal(installer.includes("netmask@2.1.3"), false);
});


test("workflow-run enrichment resolves exact run IDs in issue and PR conversation comments", async () => {
  const { enrichWorkflowRunEvidence } = require("../scripts/agent-workflow-run-lookup");
  const fence = String.fromCharCode(96).repeat(3);
  const eventBody = (sourceType, sourceId, runId) => [
    "<!-- agent-event:v1 -->", fence + "json",
    JSON.stringify({ schemaVersion: 1, taskId: "issue-546", executionId: "exec-546-test", eventId: "evt-" + runId, occurredAt: "2026-12-17T00:00:00Z", runId: String(runId) }),
    fence, "<!-- /agent-event:v1 -->"
  ].join("\n");
  const snapshot = {
    issues: [{ number: 28, body: "" }],
    pullRequests: [{ number: 557, headSha: "a".repeat(40), body: "" }],
    comments: [
      { id: 1, kind: "issue_comment", parentNumber: 28, body: eventBody("issue", "issue:28", 880028) },
      { id: 2, kind: "issue_comment", parentNumber: 557, body: eventBody("pull_request", "pull_request:557", 880557) }
    ],
    workflowRuns: []
  };
  const requested = [];
  await enrichWorkflowRunEvidence(snapshot, { actions: { getWorkflowRun: async ({ run_id }) => {
    requested.push(run_id);
    return { data: { id: run_id, name: "Agent development workspace", event: "issues", head_sha: "f".repeat(40), status: "completed", conclusion: "success", pull_requests: [] } };
  } } }, "Afthen", "wallet-money-tracker");
  assert.deepEqual(requested, [880028, 880557]);
  assert.equal(snapshot.workflowRuns.find(run => run.id === 880557).headSha, "f".repeat(40));
  assert.deepEqual(snapshot.workflowRunLookup.errors, []);
});

test("workflow-run enrichment preserves fail-closed source conflicts and caps exact lookups", async () => {
  const { enrichWorkflowRunEvidence } = require("../scripts/agent-workflow-run-lookup");
  const fence = String.fromCharCode(96).repeat(3);
  const body = sha => ["<!-- agent-task:v1 -->", fence + "json", JSON.stringify({ integration: { pullRequest: 10, checks: [{ runId: 880010, headSha: sha }] } }), fence, "<!-- /agent-task:v1 -->"].join("\n");
  const snapshot = { issues: [{ number: 1, body: body("b".repeat(40)) }, { number: 2, body: body("c".repeat(40)) }], pullRequests: [{ number: 10, headSha: "b".repeat(40) }], comments: [], workflowRuns: [] };
  let calls = 0;
  await enrichWorkflowRunEvidence(snapshot, { actions: { getWorkflowRun: async ({ run_id }) => { calls++; return { data: { id: run_id, head_sha: "d".repeat(40) } }; } } }, "Afthen", "wallet-money-tracker", { maxLookups: 1 });
  assert.equal(calls, 0);
  assert.equal(snapshot.workflowRuns[0].unavailable, true);
  assert.match(snapshot.workflowRuns[0].error, /conflicting source head SHAs/);
});


test("malformed legacy event comments are isolated as diagnostics without aborting exact-run enrichment", async () => {
  const { enrichWorkflowRunEvidence } = require("../scripts/agent-workflow-run-lookup");
  const malformed = [
    "<!-- agent-event:v1 -->", "```json",
    JSON.stringify({ schemaVersion: 1, agentId: "legacy-agent", executionId: "exec-legacy", eventId: "evt-legacy", occurredAt: "2026-12-14T13:28:27Z", runId: null }),
    "```", "<!-- /agent-event:v1 -->"
  ].join("\n");
  const snapshot = { issues: [{ number: 374, body: "" }], pullRequests: [], comments: [{ id: 7700491765, kind: "issue_comment", parentNumber: 374, body: malformed }], workflowRuns: [] };
  await enrichWorkflowRunEvidence(snapshot, { actions: { getWorkflowRun: async () => { throw new Error("no valid run reference should be requested"); } } }, "Afthen", "wallet-money-tracker");
  assert.equal(snapshot.workflowRunLookup.requested, 0);
  assert.equal(snapshot.workflowRunLookup.sourceErrors.length, 1);
  assert.match(snapshot.workflowRunLookup.sourceErrors[0].error, /agentId is not part of the event contract/);
});


test("event audit accepts source-native conversation comments emitted after their authoring run starts and completes", () => {
  const { validateAgentEventSnapshot } = require("../scripts/agent-event-audit");
  const eventBody = [
    "<!-- agent-event:v1 -->", "```json",
    JSON.stringify({
      schemaVersion: 1,
      taskId: "issue-546",
      executionId: "exec-comment-timestamp-semantics",
      eventId: "evt-comment-timestamp-semantics",
      occurredAt: "2026-12-16T09:40:00Z",
      runId: "49765169406",
      recordedAt: "2026-12-16T09:40:01Z"
    }),
    "```", "<!-- /agent-event:v1 -->"
  ].join("\n");
  const snapshot = {
    issues: [{ number: 28, body: "", createdAt: "2020-01-01T00:00:00Z" }],
    pullRequests: [{
      number: 380,
      createdAt: "2026-12-14T14:00:00Z",
      mergedAt: "2026-12-14T14:24:32Z",
      mergeCommitSha: "a".repeat(40),
      mergeCommit: { sha: "a".repeat(40), committedAt: "2026-12-14T14:24:30Z", message: "activation" },
      commits: [],
      body: ""
    }],
    comments: [{
      id: 990001,
      kind: "issue_comment",
      parentNumber: 28,
      body: eventBody,
      createdAt: "2026-12-16T09:40:00Z"
    }],
    workflowRuns: [{
      id: 49765169406,
      name: "Agent development workspace",
      event: "issues",
      headSha: "c".repeat(40),
      status: "completed",
      conclusion: "success",
      createdAt: "2026-12-16T09:33:45Z",
      updatedAt: "2026-12-16T09:39:22Z",
      runAttempt: 1,
      attempts: [],
      workflowId: 1,
      actorLogin: "Afthen",
      triggeringActorLogin: "Afthen",
      pullRequests: []
    }]
  };
  const result = validateAgentEventSnapshot(snapshot, { schemaVersion: 1, authorization: "owner-directed-history-preserving-remediation", cutoffAt: "2026-12-16T07:47:56Z", remediations: [], sourceCommitRemediationCutoffAt: "2026-12-16T02:00:37Z", sourceCommitRemediations: [], pr513SourceCommitRemediationCutoffAt: "2026-12-16T05:11:48Z", pr513SourceCommitRemediations: [] });
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.commentsChecked, 1);
  assert.equal(result.eventRunIdsChecked, 1);
});

test("does not overwrite a workflow run source SHA from another commit inventory", async () => {
  const { captureWorkflowRuns } = require("../scripts/github-task-snapshot");
  const sourceA = "a".repeat(64), sourceB = "b".repeat(64), runA = 771, runB = 772;
  const issueA = { number: 1, body: "<!-- agent-task:v1 -->\n```json\n" + JSON.stringify({ integration: { checks: [
    { name: "Regression tests", headSha: sourceA, conclusion: "success", runId: runA }
  ] } }) + "\n```\n<!-- /agent-task:v1 -->" };
  const issueB = { number: 2, body: "<!-- agent-task:v1 -->\n```json\n" + JSON.stringify({ integration: { checks: [
    { name: "Regression tests", headSha: sourceB, conclusion: "success", runId: runB }
  ] } }) + "\n```\n<!-- /agent-task:v1 -->" };
  const graphql = async (_query, variables) => {
    const repository = {};
    for (const key of Object.keys(variables).filter(key => /^sha[0-9]+$/.test(key))) {
      const sha = variables[key], index = key.slice(3);
      const node = id => ({ status: "COMPLETED", conclusion: "SUCCESS", createdAt: "2026-12-14T14:06:00Z",
        workflowRun: { databaseId: id, event: "pull_request", runAttempt: 1,
          createdAt: "2026-12-14T14:06:00Z", workflow: { databaseId: 9, name: "Regression tests" } } });
      const nodes = sha === sourceA ? [node(runA)] : [node(runA), node(runB)];
      repository["commit" + index] = { checkSuites: { nodes, pageInfo: { hasNextPage: false, endCursor: null } } };
    }
    return { repository, rateLimit: { remaining: 4900, resetAt: "2026-12-14T15:00:00Z", cost: 1 } };
  };
  const runs = await captureWorkflowRuns(graphql, "owner", "repo", [issueA, issueB]);
  assert.equal(runs.find(run => run.id === runA).headSha, sourceA);
  assert.equal(runs.find(run => run.id === runA).unavailable, undefined);
  assert.equal(runs.find(run => run.id === runB).headSha, sourceB);
});


test("validates linked issue and PR events against their distinct native timestamps", () => {
  const { validateEventBody } = require("../scripts/agent-event-audit");
  const issueTimestamp = "2026-12-16T03:08:18Z";
  const prTimestamp = "2026-12-16T03:25:59Z";
  const envelope = {
    schemaVersion: 2,
    events: [
      { eventId: "evt-505-issue-created", executionId: "exec-505-linked-open",
        runId: null, sourceId: "issue:505", sourceType: "issue", taskId: "issue-505" },
      { eventId: "evt-505-pr-opened", executionId: "exec-505-linked-open",
        runId: null, sourceId: "pull_request:505", sourceType: "pull_request", taskId: "issue-505" }
    ]
  };
  const body = "<!-- agent-event:v2 -->\n```json\n" + JSON.stringify(envelope) + "\n```\n<!-- /agent-event:v2 -->";
  const seen = new Map();
  const issueErrors = [], prErrors = [];
  const issue = validateEventBody({ number: 505, createdAt: issueTimestamp, body }, "issue #505", "2026-12-15T08:41:27Z", seen, issueErrors, true, "createdAt", "issue", 505);
  const pr = validateEventBody({ number: 505, createdAt: prTimestamp, body }, "PR #505", "2026-12-15T08:41:27Z", seen, prErrors, true, "createdAt", "pull_request", 505);
  assert.deepEqual(issueErrors, []);
  assert.deepEqual(prErrors, []);
  assert.equal(issue.eventId, "evt-505-issue-created");
  assert.equal(pr.eventId, "evt-505-pr-opened");
  assert.equal(seen.size, 2);
});

test("rejects a later body-edit timestamp masquerading as the source creation event", () => {
  const { validateEventBody } = require("../scripts/agent-event-audit");
  const createdAt = "2026-12-18T00:13:24Z";
  const occurredAt = "2026-12-18T03:05:00Z";
  const updatedAt = "2026-12-18T09:35:52Z";
  const body = "<!-- agent-event:v1 -->\n\`\`\`json\n" + JSON.stringify({
    schemaVersion: 1, taskId: "issue-577", executionId: "exec-577",
    eventId: "evt-577-update", occurredAt, runId: null
  }) + "\n\`\`\`\n<!-- /agent-event:v1 -->";
  const errors = [];
  const metadata = validateEventBody(
    { number: 577, createdAt, updatedAt, body },
    "issue #577", "2026-12-14T14:24:32Z", new Map(), errors, true, "createdAt", "issue", 577
  );
  assert.equal(metadata.eventId, "evt-577-update");
  assert.ok(errors.some(error => error.includes("occurredAt does not match its source-native createdAt timestamp")));
});

test("validates repository-qualified external workflow run correlation", () => {
  const { validateEventMetadata, renderEventMetadata, parseEventMetadata, toCommitTrailers } = require("../scripts/agent-event-metadata");
  const metadata = {
    schemaVersion: 3,
    taskId: "issue-617",
    executionId: "exec-core-rules-sync-617",
    eventId: "evt-core-rules-sync-617",
    runId: null,
    runCorrelation: { repository: "Afthen/core-rules", runId: "50437227549" }
  };
  assert.equal(validateEventMetadata(metadata), metadata);
  const parsed = parseEventMetadata(renderEventMetadata(metadata));
  assert.deepEqual(parsed.runCorrelation, metadata.runCorrelation);
  assert.equal(parsed.runId, null);
  assert.doesNotMatch(toCommitTrailers(metadata), /^Run-Id:/m);
  assert.match(toCommitTrailers(metadata), /^Run-Reference: Afthen[/]core-rules#50437227549$/m);
  const { validateCommitMetadata } = require("../scripts/agent-event-audit");
  const commitErrors = [];
  const committed = validateCommitMetadata(
    { message: toCommitTrailers(metadata), committedAt: "2026-12-19T04:00:00Z" },
    "external-reference test commit",
    new Map(),
    commitErrors,
    true
  );
  assert.deepEqual(commitErrors, []);
  assert.deepEqual(committed.runCorrelation, metadata.runCorrelation);

  assert.throws(() => validateEventMetadata({
    ...metadata,
    runCorrelation: { repository: "Afthen", runId: "50437227549" }
  }), /runCorrelation must identify an external owner\/repository/);
  assert.throws(() => validateEventMetadata({
    ...metadata,
    runCorrelation: { repository: "Afthen/core-rules", runId: "0" }
  }), /runCorrelation must identify an external owner\/repository/);
  assert.throws(() => validateEventMetadata({
    ...metadata,
    runId: "50437227549"
  }), /runCorrelation requires runId to be null/);
  assert.throws(() => validateEventMetadata({
    ...metadata,
    schemaVersion: 2
  }), /runCorrelation must identify an external owner\/repository/);
  const recordedAt = "2026-12-19T04:00:00Z";
  assert.throws(() => validateEventMetadata({ ...metadata, recordedAt }), /schemaVersion 3 event metadata must use GitHub source-native timestamps; recordedAt is legacy-only/);
  assert.throws(() => renderEventMetadata({ ...metadata, recordedAt }), /new event metadata must not add a manually authored recording timestamp/);
  assert.throws(() => toCommitTrailers({ ...metadata, recordedAt }), /new commit trailers must not add a manually authored recording timestamp/);
  const legacyWithRecordedAt = {
    schemaVersion: 2, taskId: "issue-617", executionId: "exec-legacy-617",
    eventId: "evt-legacy-617", runId: null, occurredAt: "2026-12-18T23:00:00Z",
    recordedAt
  };
  assert.equal(validateEventMetadata(legacyWithRecordedAt), legacyWithRecordedAt);
  assert.doesNotMatch(toCommitTrailers(legacyWithRecordedAt), /^(Occurred-At|Recorded-At):/m);
});

function legacyEventMetadata(value) {
  const record = { schemaVersion: 2, ...value };
  return "<!-- agent-event:v1 -->\n```json\n" + JSON.stringify(record, null, 2) + "\n```\n<!-- /agent-event:v1 -->";
}

test("rejects missing typed source identity, mixed envelopes, and preserves v1 parsing", () => {
  const { validateEventBody } = require("../scripts/agent-event-audit");
  const { renderEventMetadata } = require("../scripts/agent-event-metadata");
  const occurredAt = "2026-12-16T03:08:18Z";
  const envelope = { schemaVersion: 2, events: [
    { eventId: "evt-i", executionId: "exec-505", occurredAt, recordedAt: "2026-12-17T23:20:00Z", runId: null, sourceId: "issue:505", sourceType: "issue", taskId: "issue-505" },
    { eventId: "evt-p", executionId: "exec-505", occurredAt: "2026-12-16T03:25:59Z", recordedAt: "2026-12-17T23:20:00Z", runId: null, sourceId: "pull_request:505", sourceType: "pull_request", taskId: "issue-505" }
  ] };
  const typed = "<!-- agent-event:v2 -->\n```json\n" + JSON.stringify(envelope) + "\n```\n<!-- /agent-event:v2 -->";
  const errors = [];
  assert.equal(validateEventBody({ number: 506, createdAt: occurredAt, body: typed }, "issue #506", "2026-12-15T08:41:27Z", new Map(), errors, true, "createdAt", "issue", 506), null);
  assert.match(errors.join("\n"), /exactly one event/);
  const mixedErrors = [];
  const mixed = typed + "\n" + renderEventMetadata({ taskId: "issue-505", executionId: "exec-505", eventId: "evt-legacy", runId: null });
  assert.equal(validateEventBody({ number: 505, createdAt: occurredAt, body: mixed }, "issue #505", "2026-12-15T08:41:27Z", new Map(), mixedErrors, true, "createdAt", "issue", 505), null);
  assert.match(mixedErrors.join("\n"), /mixed v1 and v2/);
  const legacyErrors = [];
  const legacy = validateEventBody({ number: 505, createdAt: occurredAt, body: legacyEventMetadata({ taskId: "issue-505", executionId: "exec-505", eventId: "evt-legacy", occurredAt, runId: null }) }, "issue #505", "2026-12-15T08:41:27Z", new Map(), legacyErrors, true, "createdAt", "issue", 505);
  assert.equal(legacy.eventId, "evt-legacy");
  assert.deepEqual(legacyErrors, []);
});


test("ignores typed-event marker strings embedded inside fenced workspace dispatch JSON", () => {
  const { validateEventBody } = require("../scripts/agent-event-audit");
  const { renderEventMetadata } = require("../scripts/agent-event-metadata");
  const occurredAt = "2026-12-16T03:08:18Z";
  const dispatch = {
    schemaVersion: 1,
    files: [{ path: "scripts/example.js", content: 'const marker = "<!-- agent-event:v2 -->";' }]
  };
  const body = [
    "<!-- agent-workspace:dispatch:v1 -->",
    "```json",
    JSON.stringify(dispatch),
    "```",
    "<!-- authored-by:assistant -->",
    legacyEventMetadata({ taskId: "issue-546", executionId: "exec-546-created", eventId: "evt-546-created", occurredAt, runId: null })
  ].join("\n");
  const errors = [];
  const metadata = validateEventBody(
    { number: 546, createdAt: occurredAt, body },
    "issue #546",
    "2026-12-15T08:41:27Z",
    new Map(),
    errors,
    true,
    "createdAt",
    "issue",
    546
  );
  assert.deepEqual(errors, []);
  assert.equal(metadata.eventId, "evt-546-created");
});


test("does not treat event marker pairs embedded inside dispatch JSON as source metadata", () => {
  const { validateEventBody } = require("../scripts/agent-event-audit");
  const body = [
    "<!-- agent-workspace:dispatch:v1 -->",
    "```json",
    JSON.stringify({ schemaVersion: 1, files: [{ path: "scripts/example.js", content: 'const a = "<!-- agent-event:v1 -->"; const b = "<!-- /agent-event:v1 -->"; const c = "<!-- agent-event:v2 -->"; const d = "<!-- /agent-event:v2 -->";' }] }),
    "```",
    "<!-- authored-by:assistant -->"
  ].join("\n");
  const errors = [];
  const metadata = validateEventBody(
    { number: 546, createdAt: "2026-12-16T03:08:18Z", body },
    "issue #546",
    "2026-12-15T08:41:27Z",
    new Map(),
    errors,
    true,
    "createdAt",
    "issue",
    546
  );
  assert.equal(metadata, null);
  assert.match(errors.join("\n"), /no agent-event:v1 block or agent-event:v2 block/);
});


test("repository audits skip redundant work without widening permissions", () => {
  const taskGraphCore = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "agent-task-graph-core.yml"), "utf8");
  const branchLifecycleCore = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "branch-lifecycle-core.yml"), "utf8");
  const taskGraphCaller = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "agent-task-graph.yml"), "utf8");
  const taskGraphTemplate = fs.readFileSync(path.join(__dirname, "..", ".github", "audit-caller-templates", "agent-task-graph.yml"), "utf8");
  const branchCaller = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "branch-lifecycle-audit.yml"), "utf8");
  const branchTemplate = fs.readFileSync(path.join(__dirname, "..", ".github", "audit-caller-templates", "branch-lifecycle-audit.yml"), "utf8");
  const taskGraphPostCi = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "agent-task-graph-workflow-run.yml"), "utf8");
  const branchLifecyclePostCi = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "branch-lifecycle-workflow-run.yml"), "utf8");
  const newline = String.fromCharCode(10);

  assert.ok(taskGraphCore.includes(["validate:", "    needs: detect_merge", "    if: >-"].join(newline)));
  assert.ok(taskGraphCore.includes("inputs.caller_event_name != 'pull_request'"));
  assert.ok(taskGraphCore.includes("  actions: read"));
  assert.ok(taskGraphCore.includes("      actions: write"), "trusted task graph core may save checkpoints when its caller grants write");
  for (const marker of ["agent-event:v1", "agent-event:v2", "agent-task:v1"]) {
    assert.ok(taskGraphCore.includes("<!-- " + marker + " -->"), marker);
  }
  assert.ok(branchLifecycleCore.includes(["report:", "    if: >-"].join(newline)));
  assert.ok(branchLifecycleCore.includes("inputs.caller_event_name != 'issues'"));
  assert.ok(branchLifecycleCore.includes("inputs.caller_event_name != 'pull_request'"));
  assert.ok(branchLifecycleCore.includes("  actions: read"));
  assert.ok(branchLifecycleCore.includes("      actions: write"), "trusted branch core may save checkpoints when its caller grants write");
  assert.ok(taskGraphCore.includes("failedResponseRemaining"));
  assert.ok(taskGraphCore.includes("rateLimit: error.rateLimit || null"));
  assert.ok(branchLifecycleCore.includes("failedResponseRemaining"));
  assert.ok(branchLifecycleCore.includes("rateLimit: error.rateLimit || null"));

  assert.match(taskGraphCaller, /^  pull_request:/m);
  assert.ok(taskGraphCaller.includes("  actions: read"));
  assert.ok(taskGraphCaller.includes("      actions: read"));
  assert.equal(taskGraphCaller, taskGraphTemplate, "trusted task-graph caller and template must remain identical");
  assert.equal(branchCaller, branchTemplate, "trusted branch-lifecycle caller and template must remain identical");

  const taskGraphAuditJob = taskGraphPostCi.split("  audit:" + newline)[1].split("  mark-complete:")[0];
  const taskGraphMarkerJob = taskGraphPostCi.split("  mark-complete:" + newline)[1];
  const branchAuditJob = branchLifecyclePostCi.split("  audit:" + newline)[1].split("  mark-complete:")[0];
  const branchMarkerJob = branchLifecyclePostCi.split("  mark-complete:" + newline)[1];
  assert.ok(taskGraphAuditJob.includes("actions: write"));
  assert.ok(taskGraphMarkerJob.includes("actions: write"));
  assert.ok(branchAuditJob.includes("actions: write"));
  assert.ok(branchMarkerJob.includes("actions: write"));
  assert.match(branchCaller, /^  pull_request:/m);
  assert.ok(branchCaller.includes("  actions: read"));
  assert.ok(branchCaller.includes("      actions: read"));
});
