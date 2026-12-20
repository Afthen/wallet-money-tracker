"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const GIT_SHA_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function safeRelativePath(value) {
  if (typeof value !== "string" || !value || path.isAbsolute(value) || value.includes("\\") ||
      value.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Unsafe Pages build-input path: " + String(value));
  }
  return value;
}

function collectDeployInputs(manifest) {
  if (!manifest || !manifest.pages || !Array.isArray(manifest.pages.buildInputs) ||
      !Array.isArray(manifest.pages.assets) || !Array.isArray(manifest.generatedArtifacts)) {
    throw new Error("agent-repo.json must define pages.buildInputs, pages.assets, and generatedArtifacts.");
  }
  const inputs = new Set();
  for (const item of [...manifest.pages.buildInputs, ...manifest.pages.assets]) {
    inputs.add(safeRelativePath(item));
  }
  for (const artifact of manifest.generatedArtifacts) {
    if (!artifact || typeof artifact !== "object") throw new Error("Invalid generatedArtifacts entry.");
    for (const key of ["source", "output", "tsconfig"]) {
      if (artifact[key]) inputs.add(safeRelativePath(artifact[key]));
    }
  }
  if (inputs.has("package.json")) inputs.add("package-lock.json");
  return [...inputs].sort();
}

function classifyRelease(input) {
  const sourceSha = input.sourceSha;
  const mainSha = input.mainSha;
  if (!GIT_SHA_PATTERN.test(sourceSha || "") || !GIT_SHA_PATTERN.test(mainSha || "")) {
    throw new Error("Release decision requires exact source and main commit SHAs.");
  }
  if (sourceSha !== mainSha) {
    return {
      decision: "superseded",
      reason: "This workflow run is not for the current main head; the newer main SHA owns the release decision."
    };
  }
  if (!input.deployedSha) {
    return { decision: "deploy", reason: "No prior release identity exists; this is the initial Pages deployment." };
  }
  if (!GIT_SHA_PATTERN.test(input.deployedSha)) throw new Error("The deployed release identity has an invalid source SHA.");
  if (input.deployedSha === sourceSha) {
    if (input.remoteAssetsVerified === false) {
      return { decision: "deploy", reason: "The current release identity matches main, but one or more published assets failed verification; rebuild current main to repair the release." };
    }
    return { decision: "verified-no-deploy", reason: "The exact main SHA is already published and the deployed release assets pass the read-only production smoke." };
  }
  const matchedInputs = input.changedFiles.filter(file => input.deployInputs.has(file));
  if (matchedInputs.length || input.remoteAssetsVerified === false) {
    return {
      decision: "deploy",
      reason: input.remoteAssetsVerified === false
        ? "The prior release contains a missing or mismatched asset; rebuild current main to repair it."
        : "Changes since the last deployed source SHA intersect the canonical Pages build-input graph."
    };
  }
  return {
    decision: "verified-no-deploy",
    reason: "Changes since the last deployed source SHA do not affect the canonical Pages build-input graph; the published release assets pass the read-only production smoke."
  };
}

function git(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error("git " + args.join(" ") + " failed: " + String(result.stderr || result.stdout).trim());
  }
  return String(result.stdout || "").trim();
}

function validateReleaseIdentity(value) {
  return validateReleaseIdentity(value);
}

async function readRelease(url, cacheKey) {
  const target = new URL(url);
  target.searchParams.set("releaseProbe", cacheKey);
  const response = await fetch(target.toString(), {
    headers: { "Cache-Control": "no-cache", Pragma: "no-cache" }
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Could not read the deployed release identity: HTTP " + response.status);
  let value;
  try {
    value = await response.json();
  } catch (error) {
    throw new Error("The deployed release identity is not valid JSON: " + error.message);
  }
  const workflowRunId = String(value?.workflowRunId || "");
  const workflowRunAttempt = String(value?.workflowRunAttempt || "");
  if (!value || value.schemaVersion !== 1 || !GIT_SHA_PATTERN.test(value.sourceSha || "") ||
      !/^\\d+$/.test(workflowRunId) || !/^\\d+$/.test(workflowRunAttempt) ||
      value.artifactName !== "github-pages-" + workflowRunId + "-" + workflowRunAttempt ||
      !SHA256_PATTERN.test(value.manifestSha256 || "") || !SHA256_PATTERN.test(value.buildGraphSha256 || "") ||
      !Number.isSafeInteger(value.assetCount) || value.assetCount < 0 ||
      !Array.isArray(value.assets) || !SHA256_PATTERN.test(value.siteContentSha256 || "")) {
    throw new Error("The deployed release identity is missing required provenance fields.");
  }
  return value;
}

async function verifyRemoteAssets(release, baseUrl, cacheKey) {
  const expectedAssets = [...release.assets].sort((a, b) => a.path.localeCompare(b.path));
  if (expectedAssets.length !== release.assetCount) throw new Error("Release asset count does not match its asset manifest.");
  if (sha256(JSON.stringify(expectedAssets)) !== release.siteContentSha256) {
    throw new Error("Release asset manifest digest is internally inconsistent.");
  }
  const results = await Promise.all(expectedAssets.map(async asset => {
    const relativePath = safeRelativePath(asset.path);
    if (!SHA256_PATTERN.test(asset.sha256 || "")) throw new Error("Invalid asset SHA-256 for " + relativePath);
    const target = new URL(relativePath, baseUrl.endsWith("/") ? baseUrl : baseUrl + "/");
    target.searchParams.set("releaseProbe", cacheKey);
    const response = await fetch(target.toString(), {
      headers: { "Cache-Control": "no-cache", Pragma: "no-cache" }
    });
    if (response.status === 404) return { path: relativePath, valid: false, reason: "missing" };
    if (!response.ok) throw new Error("Production asset smoke failed for " + relativePath + ": HTTP " + response.status);
    const actualSha = sha256(Buffer.from(await response.arrayBuffer()));
    return { path: relativePath, valid: actualSha === asset.sha256, reason: actualSha === asset.sha256 ? "verified" : "digest-mismatch" };
  }));
  return {
    verified: results.every(result => result.valid),
    results
  };
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + "\n");
}

function appendOutput(filePath, values) {
  if (!filePath) return;
  fs.appendFileSync(filePath, Object.entries(values).map(([key, value]) => key + "=" + String(value)).join("\n") + "\n");
}

function appendSummary(filePath, record) {
  if (!filePath) return;
  const lines = [
    "## Pages release decision",
    "",
    "- **Decision:** " + record.decision,
    "- **Source SHA:** `" + record.sourceSha + "`",
    "- **Current main SHA:** `" + record.mainSha + "`",
    "- **Previously deployed SHA:** " + (record.deployedSha ? "`" + record.deployedSha + "`" : "none"),
    "- **Reason:** " + record.reason,
    "- **Changed files:** " + record.changedFiles.length,
    "- **Matched build inputs:** " + record.matchedInputs.length,
    ""
  ];
  if (record.matchedInputs.length) lines.push(...record.matchedInputs.map(file => "- `" + file + "`"));
  fs.appendFileSync(filePath, lines.join("\n") + "\n");
}

async function run() {
  const root = path.resolve(__dirname, "..");
  const sourceSha = process.env.GITHUB_SHA;
  const runId = process.env.GITHUB_RUN_ID || "local";
  const attempt = process.env.GITHUB_RUN_ATTEMPT || "1";
  const releaseUrl = process.env.PAGES_RELEASE_URL;
  const decisionPath = path.resolve(process.env.PAGES_DECISION_PATH || path.join(root, "pages-release-decision.json"));
  const manifestPath = path.join(root, "agent-repo.json");
  const manifestText = fs.readFileSync(manifestPath, "utf8");
  const manifest = JSON.parse(manifestText);
  const deployInputs = new Set(collectDeployInputs(manifest));
  const manifestSha256 = sha256(manifestText);
  if (!releaseUrl) throw new Error("PAGES_RELEASE_URL is required.");
  if (!GIT_SHA_PATTERN.test(sourceSha || "")) throw new Error("GITHUB_SHA is not an exact commit SHA.");

  git(root, ["fetch", "origin", "main", "--quiet"]);
  const mainSha = git(root, ["rev-parse", "refs/remotes/origin/main"]);
  const cacheKey = runId + "-" + attempt;
  let release = null;
  let assetSmoke = { verified: false, results: [] };
  let changedFiles = [];
  let supersededShas = [];
  let deployedSha = null;

  if (sourceSha === mainSha) {
    release = await readRelease(releaseUrl, cacheKey);
    if (release) {
      deployedSha = release.sourceSha;
      const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", deployedSha, sourceSha], { cwd: root });
      if (ancestor.status !== 0) throw new Error("The deployed source SHA is not an ancestor of current main; refusing an ambiguous release transition.");
      if (deployedSha !== sourceSha) {
        changedFiles = git(root, ["diff", "--name-only", deployedSha + ".." + sourceSha]).split("\n").filter(Boolean);
        supersededShas = git(root, ["rev-list", "--first-parent", "--reverse", deployedSha + ".." + sourceSha])
          .split("\n").filter(Boolean).filter(sha => sha !== sourceSha);
      }
      assetSmoke = await verifyRemoteAssets(release, releaseUrl.replace(/release\.json(?:\?.*)?$/, ""), cacheKey);
    }
  }

  const decision = classifyRelease({
    sourceSha,
    mainSha,
    deployedSha,
    changedFiles,
    deployInputs,
    remoteAssetsVerified: release ? assetSmoke.verified : null
  });
  const matchedInputs = changedFiles.filter(file => deployInputs.has(file));
  const record = {
    schemaVersion: 1,
    decision: decision.decision,
    reason: decision.reason,
    sourceSha,
    mainSha,
    deployedSha,
    supersededShas,
    changedFiles,
    matchedInputs,
    buildInputCount: deployInputs.size,
    manifestSha256,
    remoteAssetsVerified: release ? assetSmoke.verified : null,
    assetSmokeFailures: assetSmoke.results.filter(result => !result.valid),
    workflowRunId: runId,
    workflowRunAttempt: attempt
  };
  writeJson(decisionPath, record);
  appendOutput(process.env.GITHUB_OUTPUT, { decision: record.decision, reason: record.reason, deployed_sha: deployedSha || "", main_sha: mainSha, source_sha: sourceSha });
  appendSummary(process.env.GITHUB_STEP_SUMMARY, record);
  if (record.decision === "blocked") throw new Error(record.reason);
  process.stdout.write(JSON.stringify(record, null, 2) + "\n");
}

if (require.main === module) {
  run().catch(error => {
    const root = path.resolve(__dirname, "..");
    const sourceSha = process.env.GITHUB_SHA || "unknown";
    const runId = process.env.GITHUB_RUN_ID || "local";
    const attempt = process.env.GITHUB_RUN_ATTEMPT || "1";
    const record = {
      schemaVersion: 1,
      decision: "blocked",
      reason: String(error && error.message || error),
      sourceSha,
      mainSha: null,
      deployedSha: null,
      supersededShas: [],
      changedFiles: [],
      matchedInputs: [],
      workflowRunId: runId,
      workflowRunAttempt: attempt
    };
    writeJson(path.resolve(process.env.PAGES_DECISION_PATH || path.join(root, "pages-release-decision.json")), record);
    appendOutput(process.env.GITHUB_OUTPUT, { decision: "blocked", reason: record.reason, main_sha: "", source_sha: sourceSha });
    appendSummary(process.env.GITHUB_STEP_SUMMARY, record);
    process.stderr.write(record.reason + "\n");
    process.exitCode = 1;
  });
}

module.exports = { collectDeployInputs, classifyRelease, sha256, validateReleaseIdentity, verifyRemoteAssets };
