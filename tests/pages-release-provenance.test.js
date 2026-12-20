"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  buildGraphDigest,
  buildReleaseRecord,
  collectAssetHashes,
  findSuccessfulDeployment,
  normalizedUrl,
  sha256
} = require("../scripts/pages-release-provenance");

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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pages-assets-"));
  try {
    fs.mkdirSync(path.join(root, "js"));
    fs.writeFileSync(path.join(root, "index.html"), "home");
    fs.writeFileSync(path.join(root, "js", "app.js"), "app");
    fs.writeFileSync(path.join(root, "release.json"), "{}");
    const assets = collectAssetHashes(root);
    assert.deepEqual(assets.map(asset => asset.path), ["index.html", "js/app.js"]);
    assert.equal(assets[0].sha256, sha256(Buffer.from("home")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("build graph digest includes manifest assets, generated sources/configs, and npm lockfile", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pages-graph-"));
  try {
    const files = [
      "agent-repo.json", "index.html", "package.json", "package-lock.json",
      "scripts/build-pages-site.js", "src/app.ts", "src/domain.ts",
      "js/app.js", "js/domain.js", "tsconfig.app.json"
    ];
    for (const file of files) {
      const target = path.join(root, file);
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
    const result = buildGraphDigest(root, manifest);
    assert.equal(result.buildInputCount, files.length);
    assert.match(result.buildGraphSha256, /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("deployment lookup requires a successful record for the exact SHA and URL", async () => {
  const previousFetch = global.fetch;
  const calls = [];
  global.fetch = async url => {
    const value = String(url);
    calls.push(value);
    if (value.includes("/deployments?")) {
      return new Response(JSON.stringify([{
        id: 42,
        sha: "a".repeat(64),
        environment: "github-pages",
        created_at: "2026-12-20T00:00:00Z"
      }]), { status: 200 });
    }
    return new Response(JSON.stringify([{
      state: "success",
      environment_url: "https://example.test/app/",
      updated_at: "2026-12-20T00:01:00Z",
      url: "https://api.github.com/deployments/42/statuses/7"
    }]), { status: 200 });
  };
  const previousRepository = process.env.GITHUB_REPOSITORY;
  process.env.GITHUB_REPOSITORY = "Afthen/wallet-money-tracker";
  try {
    const result = await findSuccessfulDeployment({
      sourceSha: "a".repeat(64),
      pageUrl: "https://example.test/app"
    });
    assert.equal(result.deploymentId, 42);
    assert.equal(result.deploymentStatusUpdatedAt, "2026-12-20T00:01:00Z");
    assert.equal(calls.length, 2);
  } finally {
    global.fetch = previousFetch;
    if (previousRepository === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = previousRepository;
  }
});

test("deployment URL comparison ignores a trailing slash only", () => {
  assert.equal(normalizedUrl("https://example.test/app/"), normalizedUrl("https://example.test/app"));
  assert.notEqual(normalizedUrl("https://example.test/app"), normalizedUrl("https://example.test/other"));
});
