"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {
  collectDeployInputs,
  classifyRelease,
  sha256,
  validateReleaseIdentity,
  verifyRemoteAssets
} = require("../scripts/pages-release-decision");
const {
  buildGraphDigest,
  buildReleaseRecord,
  collectAssetHashes,
  findSuccessfulDeployment,
  normalizedUrl
} = require("../scripts/pages-release-provenance");

const root = path.resolve(__dirname, "..");
const workflowPath = ".github/workflows/deploy-pages.yml";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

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
  assert.match(workflow, /steps\.final_freshness\.outputs\.deploy_allowed == 'true'/);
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
  assert.match(workflow, /permissions:\n      contents: read\n      pages: write\n      id-token: write\n      deployments: read/);
  assert.match(workflow, /GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
  assert.doesNotMatch(workflow, /actions:\s*write|deployments:\s*write/);
  const workflowsDirectory = path.join(root, ".github", "workflows");
  const deployWorkflows = fs.readdirSync(workflowsDirectory)
    .filter(name => /deploy.*pages|pages.*deploy/i.test(name));
  assert.deepEqual(deployWorkflows, ["deploy-pages.yml"]);
});

test("Pages deploy inputs derive from the canonical manifest and generated-artifact graph", () => {
  const inputs = collectDeployInputs({
    pages: {
      buildInputs: ["agent-repo.json", "package.json", "src/app.ts"],
      assets: ["index.html", "js/app.js"]
    },
    generatedArtifacts: [{
      source: "src/domain.ts",
      output: "js/domain.js",
      tsconfig: "tsconfig.build.json"
    }]
  });
  assert.deepEqual(inputs, [
    "agent-repo.json", "index.html", "js/app.js", "js/domain.js",
    "package-lock.json", "package.json", "src/app.ts", "src/domain.ts", "tsconfig.build.json"
  ]);
});

test("Pages input collection rejects unsafe manifest paths", () => {
  assert.throws(() => collectDeployInputs({
    pages: { buildInputs: ["../secrets.txt"], assets: ["index.html"] },
    generatedArtifacts: []
  }), /Unsafe Pages build-input path/);
});

test("first Pages deployment is always deploy-required", () => {
  const result = classifyRelease({
    sourceSha: SHA_A, mainSha: SHA_A, deployedSha: null,
    changedFiles: [], deployInputs: new Set(), remoteAssetsVerified: null
  });
  assert.equal(result.decision, "deploy");
});

test("a run for an old main SHA is superseded, never deployed", () => {
  const result = classifyRelease({
    sourceSha: SHA_A, mainSha: SHA_B, deployedSha: null,
    changedFiles: [], deployInputs: new Set(), remoteAssetsVerified: null
  });
  assert.equal(result.decision, "superseded");
});

test("changes to canonical Pages inputs require deployment", () => {
  const result = classifyRelease({
    sourceSha: SHA_B, mainSha: SHA_B, deployedSha: SHA_A,
    changedFiles: ["README.md", "src/domain.ts"],
    deployInputs: new Set(["src/domain.ts"]),
    remoteAssetsVerified: true
  });
  assert.equal(result.decision, "deploy");
});

test("tooling-only changes produce a verified no-deploy decision", () => {
  const result = classifyRelease({
    sourceSha: SHA_B, mainSha: SHA_B, deployedSha: SHA_A,
    changedFiles: ["scripts/pages-release-decision.js", "tests/deploy-pages-workflow.test.js"],
    deployInputs: new Set(["index.html", "src/app.ts"]),
    remoteAssetsVerified: true
  });
  assert.equal(result.decision, "verified-no-deploy");
});

test("a matching deployed SHA is no-deploy only when the remote assets verify", () => {
  const verified = classifyRelease({
    sourceSha: SHA_A, mainSha: SHA_A, deployedSha: SHA_A,
    changedFiles: [], deployInputs: new Set(), remoteAssetsVerified: true
  });
  const repair = classifyRelease({
    sourceSha: SHA_A, mainSha: SHA_A, deployedSha: SHA_A,
    changedFiles: [], deployInputs: new Set(), remoteAssetsVerified: false
  });
  assert.equal(verified.decision, "verified-no-deploy");
  assert.equal(repair.decision, "deploy");
});

test("remote asset smoke compares exact bytes with the release manifest", async () => {
  const bytes = Buffer.from("static asset");
  const assets = [{ path: "index.html", sha256: sha256(bytes) }];
  const release = { assets, assetCount: 1, siteContentSha256: sha256(JSON.stringify(assets)) };
  const previousFetch = global.fetch;
  global.fetch = async () => new Response(bytes, { status: 200 });
  try {
    const result = await verifyRemoteAssets(release, "https://example.test/app/", "run-1");
    assert.equal(result.verified, true);
    assert.equal(result.results[0].reason, "verified");
  } finally {
    global.fetch = previousFetch;
  }
});

test("remote asset smoke reports a mismatched published asset", async () => {
  const expected = Buffer.from("expected");
  const assets = [{ path: "index.html", sha256: sha256(expected) }];
  const release = { assets, assetCount: 1, siteContentSha256: sha256(JSON.stringify(assets)) };
  const previousFetch = global.fetch;
  global.fetch = async () => new Response(Buffer.from("stale"), { status: 200 });
  try {
    const result = await verifyRemoteAssets(release, "https://example.test/app/", "run-2");
    assert.equal(result.verified, false);
    assert.equal(result.results[0].reason, "digest-mismatch");
  } finally {
    global.fetch = previousFetch;
  }
});

test("release record binds source SHA, workflow attempt, artifact identity, and content digest", () => {
  const assets = [
    { path: "js/app.js", sha256: "b".repeat(64) },
    { path: "index.html", sha256: "a".repeat(64) }
  ];
  const record = buildReleaseRecord({
    sourceSha: "c".repeat(64),
    workflowRunId: 123,
    workflowRunAttempt: 2,
    artifactName: "github-pages-123-2",
    manifestSha256: "d".repeat(64),
    buildGraphSha256: "e".repeat(64),
    assets
  });
  assert.deepEqual(record.assets.map(asset => asset.path), ["index.html", "js/app.js"]);
  assert.equal(record.sourceSha, "c".repeat(64));
  assert.equal(record.workflowRunId, "123");
  assert.equal(record.workflowRunAttempt, "2");
  assert.equal(record.artifactName, "github-pages-123-2");
  assert.equal(record.assetCount, 2);
  assert.equal(record.siteContentSha256, sha256(JSON.stringify(record.assets)));
});

test("asset manifest hashes every built file except its self-referential release.json", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pages-assets-"));
  try {
    fs.mkdirSync(path.join(directory, "js"));
    fs.writeFileSync(path.join(directory, "index.html"), "home");
    fs.writeFileSync(path.join(directory, "js", "app.js"), "app");
    fs.writeFileSync(path.join(directory, "release.json"), "{}");
    const assets = collectAssetHashes(directory);
    assert.deepEqual(assets.map(asset => asset.path), ["index.html", "js/app.js"]);
    assert.equal(assets[0].sha256, sha256(Buffer.from("home")));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("build graph digest includes manifest assets, generated sources/configs, and npm lockfile", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pages-graph-"));
  try {
    const files = [
      "agent-repo.json", "index.html", "package.json", "package-lock.json",
      "scripts/build-pages-site.js", "src/app.ts", "src/domain.ts",
      "js/app.js", "js/domain.js", "tsconfig.app.json"
    ];
    for (const file of files) {
      const target = path.join(directory, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file);
    }
    const manifest = {
      pages: {
        buildInputs: ["agent-repo.json", "package.json", "scripts/build-pages-site.js", "src/app.ts"],
        assets: ["index.html", "js/app.js"]
      },
      generatedArtifacts: [{ source: "src/domain.ts", output: "js/domain.js", tsconfig: "tsconfig.app.json" }]
    };
    const result = buildGraphDigest(directory, manifest);
    assert.equal(result.buildInputCount, files.length);
    assert.match(result.buildGraphSha256, /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("deployment lookup requires a successful record for the exact SHA and URL", async () => {
  const previousFetch = global.fetch;
  const previousRepository = process.env.GITHUB_REPOSITORY;
  const calls = [];
  const previousToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "test-pages-token";
  global.fetch = async (url, options) => {
    const value = String(url);
    calls.push({ url: value, authorization: options?.headers?.Authorization });
    if (value.includes("/deployments?")) {
      return new Response(JSON.stringify([{
        id: 42, sha: SHA_A, environment: "github-pages", created_at: "2026-12-20T00:00:00Z"
      }]), { status: 200 });
    }
    return new Response(JSON.stringify([{
      state: "success",
      environment_url: "https://example.test/app/",
      updated_at: "2026-12-20T00:01:00Z",
      url: "https://api.github.com/deployments/42/statuses/7"
    }]), { status: 200 });
  };
  process.env.GITHUB_REPOSITORY = "Afthen/wallet-money-tracker";
  try {
    const result = await findSuccessfulDeployment({ sourceSha: SHA_A, pageUrl: "https://example.test/app" });
    assert.equal(result.deploymentId, 42);
    assert.equal(result.deploymentStatusState, "success");
    assert.equal(result.deploymentStatusUpdatedAt, "2026-12-20T00:01:00Z");
    assert.equal(calls.length, 2);
    assert.ok(calls.every(call => call.authorization === "Bearer test-pages-token"));
  } finally {
    global.fetch = previousFetch;
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
    if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousToken;
  }
});

test("deployment lookup accepts the current run's in-progress record after public asset verification", async () => {
  const previousFetch = global.fetch;
  const previousRepository = process.env.GITHUB_REPOSITORY;
  const previousToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "test-pages-token";
  process.env.GITHUB_REPOSITORY = "Afthen/wallet-money-tracker";
  global.fetch = async url => {
    const value = String(url);
    if (value.includes("/deployments?")) {
      return new Response(JSON.stringify([{
        id: 44, sha: SHA_A, environment: "github-pages", created_at: "2026-12-20T00:00:00Z"
      }]), { status: 200 });
    }
    return new Response(JSON.stringify([{
      state: "in_progress",
      environment_url: "",
      target_url: "https://github.com/Afthen/wallet-money-tracker/actions/runs/123/job/456",
      updated_at: "2026-12-20T00:01:00Z",
      url: "https://api.github.com/deployments/44/statuses/9"
    }]), { status: 200 });
  };
  try {
    const result = await findSuccessfulDeployment({
      sourceSha: SHA_A,
      pageUrl: "https://example.test/app",
      workflowRunId: "123"
    });
    assert.equal(result.deploymentId, 44);
    assert.equal(result.deploymentStatusState, "in_progress");
    assert.equal(result.environmentUrl, "https://example.test/app");
  } finally {
    global.fetch = previousFetch;
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
    if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousToken;
  }
});

test("deployment lookup rejects an in-progress record from a different workflow run", async () => {
  const previousFetch = global.fetch;
  const previousRepository = process.env.GITHUB_REPOSITORY;
  const previousToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "test-pages-token";
  process.env.GITHUB_REPOSITORY = "Afthen/wallet-money-tracker";
  global.fetch = async url => {
    const value = String(url);
    if (value.includes("/deployments?")) {
      return new Response(JSON.stringify([{
        id: 45, sha: SHA_A, environment: "github-pages", created_at: "2026-12-20T00:00:00Z"
      }]), { status: 200 });
    }
    return new Response(JSON.stringify([{
      state: "in_progress",
      environment_url: "",
      target_url: "https://github.com/Afthen/wallet-money-tracker/actions/runs/124/job/457",
      updated_at: "2026-12-20T00:01:00Z",
      url: "https://api.github.com/deployments/45/statuses/10"
    }]), { status: 200 });
  };
  try {
    await assert.rejects(
      findSuccessfulDeployment({
        sourceSha: SHA_A,
        pageUrl: "https://example.test/app",
        workflowRunId: "123"
      }),
      error => error instanceof Error && error.message.includes("No successful github-pages deployment record matches")
    );
  } finally {
    global.fetch = previousFetch;
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
    if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousToken;
  }
});

test("deployed release identity requires complete source, workflow, artifact, and digest provenance", () => {
  const valid = {
    schemaVersion: 1,
    sourceSha: SHA_A,
    workflowRunId: "123",
    workflowRunAttempt: "2",
    artifactName: "github-pages-123-2",
    manifestSha256: "a".repeat(64),
    buildGraphSha256: "b".repeat(64),
    siteContentSha256: "c".repeat(64),
    assetCount: 0,
    assets: []
  };
  assert.equal(validateReleaseIdentity(valid), valid);
  assert.throws(() => validateReleaseIdentity({ ...valid, artifactName: "" }), /required provenance fields/);
  assert.throws(() => validateReleaseIdentity({ ...valid, artifactName: "github-pages-999-2" }), /required provenance fields/);
  assert.throws(() => validateReleaseIdentity({ ...valid, workflowRunId: "not-a-run" }), /required provenance fields/);
  assert.throws(() => validateReleaseIdentity({ ...valid, buildGraphSha256: "bad" }), /required provenance fields/);
  assert.throws(() => validateReleaseIdentity({ ...valid, assetCount: -1 }), /required provenance fields/);
});

test("deployment lookup rejects an older success superseded by a later failed status", async () => {
  const previousFetch = global.fetch;
  const previousRepository = process.env.GITHUB_REPOSITORY;
  const previousToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "test-pages-token";
  global.fetch = async url => {
    const value = String(url);
    if (value.includes("/deployments?")) {
      return new Response(JSON.stringify([{
        id: 43, sha: SHA_A, environment: "github-pages", created_at: "2026-12-20T00:00:00Z"
      }]), { status: 200 });
    }
    return new Response(JSON.stringify([
      {
        state: "failure",
        environment_url: "https://example.test/app/",
        updated_at: "2026-12-20T00:02:00Z",
        url: "https://api.github.com/deployments/43/statuses/8"
      },
      {
        state: "success",
        environment_url: "https://example.test/app/",
        updated_at: "2026-12-20T00:01:00Z",
        url: "https://api.github.com/deployments/43/statuses/7"
      }
    ]), { status: 200 });
  };
  process.env.GITHUB_REPOSITORY = "Afthen/wallet-money-tracker";
  try {
    await assert.rejects(
      findSuccessfulDeployment({ sourceSha: SHA_A, pageUrl: "https://example.test/app" }),
      error => error instanceof Error && error.message.includes("No successful github-pages deployment record matches")
    );
  } finally {
    global.fetch = previousFetch;
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
    if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousToken;
  }
});

test("deployment URL comparison ignores only a trailing slash", () => {
  assert.equal(normalizedUrl("https://example.test/app/"), normalizedUrl("https://example.test/app"));
  assert.notEqual(normalizedUrl("https://example.test/app"), normalizedUrl("https://example.test/other"));
});


test("isolated HTTP rollback drill restores the retained known-good Pages artifact", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pages-rollback-drill-"));
  const knownGood = path.join(directory, "artifact-known-good");
  const candidate = path.join(directory, "artifact-candidate");
  const current = path.join(directory, "current");
  let server;
  const createArtifact = (target, sourceSha, marker, runId) => {
    fs.mkdirSync(path.join(target, "js"), { recursive: true });
    fs.writeFileSync(path.join(target, "index.html"), "<main>" + marker + "</main>");
    fs.writeFileSync(path.join(target, "service-worker.js"), "self.releaseMarker = " + JSON.stringify(marker) + ";");
    fs.writeFileSync(path.join(target, "js", "app.js"), "globalThis.releaseMarker = " + JSON.stringify(marker) + ";");
    const assets = collectAssetHashes(target);
    const release = buildReleaseRecord({
      sourceSha,
      workflowRunId: runId,
      workflowRunAttempt: 1,
      artifactName: "github-pages-" + runId + "-1",
      manifestSha256: sha256(Buffer.from("manifest-" + marker)),
      buildGraphSha256: sha256(Buffer.from("build-graph-" + marker)),
      assets
    });
    fs.writeFileSync(path.join(target, "release.json"), JSON.stringify(release, null, 2));
    return release;
  };
  const verifyCurrent = async (expected, baseUrl) => {
    const response = await fetch(new URL("release.json", baseUrl));
    assert.equal(response.status, 200);
    const published = await response.json();
    assert.equal(published.sourceSha, expected.sourceSha);
    assert.equal(published.artifactName, expected.artifactName);
    assert.equal(published.siteContentSha256, expected.siteContentSha256);
    const smoke = await verifyRemoteAssets(published, baseUrl, "rollback-drill-" + expected.workflowRunId);
    assert.equal(smoke.verified, true, JSON.stringify(smoke.results));
    return published;
  };
  try {
    const goodRelease = createArtifact(knownGood, SHA_A, "known-good", 9001);
    const candidateRelease = createArtifact(candidate, SHA_B, "candidate", 9002);
    fs.cpSync(knownGood, current, { recursive: true });
    server = http.createServer((request, response) => {
      const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname).replace(/^\/+/, "");
      const currentRoot = path.resolve(current);
      const filePath = path.resolve(currentRoot, pathname);
      if (filePath !== currentRoot && !filePath.startsWith(currentRoot + path.sep)) {
        response.writeHead(403).end();
        return;
      }
      fs.readFile(filePath, (error, bytes) => {
        if (error) {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, { "Cache-Control": "no-store" });
        response.end(bytes);
      });
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    const baseUrl = "http://127.0.0.1:" + address.port + "/";
    await verifyCurrent(goodRelease, baseUrl);

    const next = path.join(directory, "current.next");
    const previous = path.join(directory, "current.previous");
    fs.cpSync(candidate, next, { recursive: true });
    fs.renameSync(current, previous);
    fs.renameSync(next, current);
    await verifyCurrent(candidateRelease, baseUrl);

    const rollback = path.join(directory, "current.rollback");
    const failed = path.join(directory, "current.failed");
    fs.cpSync(knownGood, rollback, { recursive: true });
    fs.renameSync(current, failed);
    fs.renameSync(rollback, current);
    const restored = await verifyCurrent(goodRelease, baseUrl);
    assert.equal(restored.sourceSha, SHA_A);
    assert.equal(fs.readFileSync(path.join(current, "index.html"), "utf8"), "<main>known-good</main>");
    assert.equal(fs.existsSync(knownGood), true, "the retained known-good artifact must remain immutable");
    assert.equal(fs.existsSync(candidate), true, "the promoted candidate must remain available for diagnosis");
    assert.equal(fs.existsSync(failed), true, "the failed candidate must remain available for diagnosis");
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});


test("commit identities accept exactly SHA-1 or SHA-256 lengths", () => {
  assert.equal(classifyRelease({
    sourceSha: "a".repeat(40), mainSha: "a".repeat(40), deployedSha: null,
    changedFiles: [], deployInputs: new Set(), remoteAssetsVerified: null
  }).decision, "deploy");
  assert.equal(classifyRelease({
    sourceSha: "a".repeat(64), mainSha: "a".repeat(64), deployedSha: null,
    changedFiles: [], deployInputs: new Set(), remoteAssetsVerified: null
  }).decision, "deploy");
  for (const invalid of ["a".repeat(39), "a".repeat(41), "a".repeat(63), "a".repeat(65)]) {
    assert.throws(() => classifyRelease({
      sourceSha: invalid, mainSha: invalid, deployedSha: null,
      changedFiles: [], deployInputs: new Set(), remoteAssetsVerified: null
    }), /exact source and main commit SHAs/);
  }
});

test("release asset and site-content identities require full SHA-256 digests", async () => {
  const assets = [{ path: "index.html", sha256: "a".repeat(40) }];
  const invalidAsset = {
    assets,
    assetCount: 1,
    siteContentSha256: sha256(JSON.stringify(assets))
  };
  await assert.rejects(
    verifyRemoteAssets(invalidAsset, "https://example.test/app/", "invalid-digest"),
    /Invalid asset SHA-256/
  );
});

test("Pages jobs fetch the triggering branch ref before detaching to the exact SHA", () => {
  const workflow = fs.readFileSync(path.join(root, workflowPath), "utf8");
  const branchRefCheckouts = workflow.split("ref: ${{ github.ref }}").length - 1;
  const exactShaDetaches = workflow.split('git checkout --detach "$GITHUB_SHA"').length - 1;
  assert.equal(branchRefCheckouts, 5,
    "every Pages job must fetch an advertised branch ref rather than a raw commit SHA");
  assert.equal(exactShaDetaches, 5,
    "every Pages job must select the exact triggering commit after fetching full branch history");
  assert.equal(workflow.includes("ref: ${{ github.sha }}"), false);
});
