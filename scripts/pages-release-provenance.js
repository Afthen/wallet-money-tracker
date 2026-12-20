"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { collectDeployInputs, sha256, verifyRemoteAssets } = require("./pages-release-decision");

function listFiles(directory, prefix = "") {
  const result = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relativePath = prefix ? prefix + "/" + entry.name : entry.name;
    const fullPath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Pages output must not contain symbolic links: " + relativePath);
    if (entry.isDirectory()) result.push(...listFiles(fullPath, relativePath));
    else if (entry.isFile()) result.push(relativePath);
    else throw new Error("Unsupported Pages output entry: " + relativePath);
  }
  return result;
}

function collectAssetHashes(siteDirectory) {
  if (!fs.existsSync(siteDirectory) || !fs.statSync(siteDirectory).isDirectory()) {
    throw new Error("Pages output directory does not exist: " + siteDirectory);
  }
  return listFiles(siteDirectory)
    .filter(relativePath => relativePath !== "release.json")
    .map(relativePath => ({
      path: relativePath,
      sha256: sha256(fs.readFileSync(path.join(siteDirectory, relativePath)))
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

function buildGraphDigest(root, manifest) {
  const inputs = collectDeployInputs(manifest);
  const files = inputs.map(relativePath => {
    const fullPath = path.join(root, relativePath);
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      throw new Error("Required Pages build input is missing: " + relativePath);
    }
    return { path: relativePath, sha256: sha256(fs.readFileSync(fullPath)) };
  });
  return { buildGraphSha256: sha256(JSON.stringify(files)), buildInputCount: files.length };
}

function buildReleaseRecord(input) {
  if (!/^[a-f0-9]{40,64}$/i.test(input.sourceSha || "")) throw new Error("Release source SHA is invalid.");
  if (!input.workflowRunId || !input.workflowRunAttempt || !input.artifactName) {
    throw new Error("Release identity requires workflow run, attempt, and artifact name.");
  }
  const assets = [...input.assets].sort((a, b) => a.path.localeCompare(b.path));
  return {
    schemaVersion: 1,
    sourceSha: input.sourceSha,
    workflowRunId: String(input.workflowRunId),
    workflowRunAttempt: String(input.workflowRunAttempt),
    artifactName: input.artifactName,
    manifestSha256: input.manifestSha256,
    buildGraphSha256: input.buildGraphSha256,
    siteContentSha256: sha256(JSON.stringify(assets)),
    assetCount: assets.length,
    assets
  };
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + "\n");
}

async function fetchRelease(url, cacheKey) {
  const target = new URL(url);
  target.searchParams.set("releaseProbe", cacheKey);
  const response = await fetch(target.toString(), {
    headers: { "Cache-Control": "no-cache", Pragma: "no-cache" }
  });
  if (!response.ok) throw new Error("Public Pages release.json returned HTTP " + response.status);
  return response.json();
}

function normalizedUrl(value) {
  return String(value || "").replace(/\/+$/, "");
}

async function findSuccessfulDeployment(input) {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository || !/^[^/]+\/[^/]+$/.test(repository)) throw new Error("GITHUB_REPOSITORY is required to verify the Pages deployment record.");
  const apiBase = (process.env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
  const deploymentsUrl = new URL(apiBase + "/repos/" + repository + "/deployments");
  deploymentsUrl.searchParams.set("sha", input.sourceSha);
  deploymentsUrl.searchParams.set("environment", "github-pages");
  deploymentsUrl.searchParams.set("per_page", "20");
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN is required for authenticated Pages deployment verification.");
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "wallet-money-tracker-pages-provenance",
    Authorization: "Bearer " + token
  };
  const deploymentsResponse = await fetch(deploymentsUrl.toString(), { headers });
  if (!deploymentsResponse.ok) throw new Error("GitHub deployment lookup failed: HTTP " + deploymentsResponse.status);
  const deployments = await deploymentsResponse.json();
  if (!Array.isArray(deployments)) throw new Error("GitHub deployment lookup returned an invalid response.");
  deployments.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  for (const deployment of deployments) {
    if (deployment.sha !== input.sourceSha || deployment.environment !== "github-pages") continue;
    const statusesUrl = new URL(apiBase + "/repos/" + repository + "/deployments/" + deployment.id + "/statuses");
    statusesUrl.searchParams.set("per_page", "20");
    const statusesResponse = await fetch(statusesUrl.toString(), { headers });
    if (!statusesResponse.ok) throw new Error("GitHub deployment-status lookup failed: HTTP " + statusesResponse.status);
    const statuses = await statusesResponse.json();
    if (!Array.isArray(statuses)) throw new Error("GitHub deployment-status lookup returned an invalid response.");
    const latestStatus = [...statuses].sort((a, b) =>
      String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || ""))
    )[0];
    const successfulStatus = latestStatus?.state === "success" &&
      normalizedUrl(latestStatus.environment_url) === normalizedUrl(input.pageUrl);
    const currentRunInProgress = latestStatus?.state === "in_progress" &&
      input.workflowRunId &&
      String(latestStatus.target_url || "").includes(
        "/actions/runs/" + String(input.workflowRunId) + "/"
      ) &&
      (!latestStatus.environment_url ||
        normalizedUrl(latestStatus.environment_url) === normalizedUrl(input.pageUrl));
    if (successfulStatus || currentRunInProgress) {
      return {
        deploymentId: deployment.id,
        deploymentCreatedAt: deployment.created_at,
        deploymentStatusUpdatedAt: latestStatus.updated_at || latestStatus.created_at,
        deploymentStatusUrl: latestStatus.url,
        deploymentStatusState: latestStatus.state,
        environmentUrl: latestStatus.environment_url || input.pageUrl
      };
    }
  }
  throw new Error("No successful github-pages deployment record matches the exact source SHA and published URL.");
}

async function prepare() {
  const root = path.resolve(__dirname, "..");
  const siteDirectory = path.resolve(process.env.PAGES_SITE_DIR || path.join(root, "_site"));
  const manifestText = fs.readFileSync(path.join(root, "agent-repo.json"), "utf8");
  const manifest = JSON.parse(manifestText);
  const graph = buildGraphDigest(root, manifest);
  const record = buildReleaseRecord({
    sourceSha: process.env.GITHUB_SHA,
    workflowRunId: process.env.GITHUB_RUN_ID,
    workflowRunAttempt: process.env.GITHUB_RUN_ATTEMPT,
    artifactName: process.env.PAGES_ARTIFACT_NAME,
    manifestSha256: sha256(manifestText),
    buildGraphSha256: graph.buildGraphSha256,
    assets: collectAssetHashes(siteDirectory)
  });
  writeJson(path.join(siteDirectory, "release.json"), record);
  process.stdout.write(JSON.stringify({
    sourceSha: record.sourceSha,
    workflowRunId: record.workflowRunId,
    workflowRunAttempt: record.workflowRunAttempt,
    artifactName: record.artifactName,
    buildGraphSha256: record.buildGraphSha256,
    siteContentSha256: record.siteContentSha256,
    assetCount: record.assetCount,
    buildInputCount: graph.buildInputCount
  }, null, 2) + "\n");
}

async function verify() {
  const expectedPath = path.resolve(process.env.PAGES_EXPECTED_RELEASE || path.join(path.resolve(__dirname, ".."), "_site", "release.json"));
  const expected = process.env.PAGES_EXPECTED_RELEASE_BASE64
    ? JSON.parse(Buffer.from(process.env.PAGES_EXPECTED_RELEASE_BASE64, "base64").toString("utf8"))
    : JSON.parse(fs.readFileSync(expectedPath, "utf8"));
  const pageUrl = process.env.PAGES_PAGE_URL;
  const artifactId = process.env.PAGES_ARTIFACT_ID;
  const runId = process.env.GITHUB_RUN_ID || "local";
  const attempt = process.env.GITHUB_RUN_ATTEMPT || "1";
  if (!pageUrl || !artifactId) throw new Error("PAGES_PAGE_URL and PAGES_ARTIFACT_ID are required for post-deploy verification.");
  const baseUrl = pageUrl.endsWith("/") ? pageUrl : pageUrl + "/";
  const remote = await fetchRelease(new URL("release.json", baseUrl).toString(), runId + "-" + attempt);
  for (const key of ["schemaVersion", "sourceSha", "workflowRunId", "workflowRunAttempt", "artifactName",
    "manifestSha256", "buildGraphSha256", "siteContentSha256", "assetCount"]) {
    if (remote[key] !== expected[key]) throw new Error("Published release identity mismatch for " + key + ".");
  }
  if (JSON.stringify(remote.assets) !== JSON.stringify(expected.assets)) {
    throw new Error("Published release asset manifest does not match the exact uploaded Pages artifact.");
  }
  const smoke = await verifyRemoteAssets(expected, baseUrl, runId + "-" + attempt);
  if (!smoke.verified) {
    throw new Error("Published Pages asset verification failed: " +
      smoke.results.filter(result => !result.valid).map(result => result.path + " (" + result.reason + ")").join(", "));
  }
  const deployment = await findSuccessfulDeployment({
    sourceSha: expected.sourceSha,
    pageUrl,
    workflowRunId: expected.workflowRunId
  });
  const provenance = {
    schemaVersion: 1,
    decision: "deployed-and-verified",
    sourceSha: expected.sourceSha,
    workflowRunId: expected.workflowRunId,
    workflowRunAttempt: expected.workflowRunAttempt,
    artifactName: expected.artifactName,
    artifactId: String(artifactId),
    manifestSha256: expected.manifestSha256,
    buildGraphSha256: expected.buildGraphSha256,
    siteContentSha256: expected.siteContentSha256,
    assetCount: expected.assetCount,
    pageUrl,
    ...deployment,
    verification: {
      releaseIdentity: true,
      assetCount: smoke.results.length,
      allAssetsMatched: true,
      deploymentStatusAtVerification: deployment.deploymentStatusState,
      deploymentRecordMatchesCurrentRun: true
    }
  };
  const outputPath = path.resolve(process.env.PAGES_PROVENANCE_PATH || path.join(path.resolve(__dirname, ".."), "pages-release-provenance.json"));
  writeJson(outputPath, provenance);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
      "## Pages deployment provenance verified",
      "",
      "- **Source SHA:** `" + provenance.sourceSha + "`",
      "- **Workflow run:** " + provenance.workflowRunId + " / attempt " + provenance.workflowRunAttempt,
      "- **Pages artifact:** " + provenance.artifactName + " (ID " + provenance.artifactId + ")",
      "- **Site content SHA-256:** `" + provenance.siteContentSha256 + "`",
      "- **Deployment ID:** " + provenance.deploymentId,
      "- **Deployment URL:** " + provenance.pageUrl,
      "- **Assets verified:** " + provenance.assetCount,
      ""
    ].join("\n") + "\n");
  }
  process.stdout.write(JSON.stringify(provenance, null, 2) + "\n");
}

async function main() {
  const command = process.argv[2];
  if (command === "prepare") return prepare();
  if (command === "verify") return verify();
  throw new Error("Usage: node scripts/pages-release-provenance.js <prepare|verify>");
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(String(error && error.message || error) + "\n");
    process.exitCode = 1;
  });
}

module.exports = { buildGraphDigest, buildReleaseRecord, collectAssetHashes, findSuccessfulDeployment, normalizedUrl, sha256 };
