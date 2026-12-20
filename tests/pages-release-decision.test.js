"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { collectDeployInputs, classifyRelease, sha256, verifyRemoteAssets } = require("../scripts/pages-release-decision");

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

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
    "agent-repo.json",
    "index.html",
    "js/app.js",
    "js/domain.js",
    "package-lock.json",
    "package.json",
    "src/app.ts",
    "src/domain.ts",
    "tsconfig.build.json"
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
    changedFiles: ["scripts/pages-release-decision.js", "tests/pages-release-decision.test.js"],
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

test("remote asset smoke compares the exact bytes with the release manifest", async () => {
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

test("remote asset smoke reports a missing or mismatched published asset", async () => {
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
