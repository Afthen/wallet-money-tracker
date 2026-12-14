"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const MANIFEST_NAME = "SHA256SUMS.json";
const DIGEST_PATTERN = /^[a-f0-9]{64}$/;

function assertRegularFile(filePath, description) {
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(description + " must be a regular file, not a symlink or special file.");
  }
  return stat;
}

function safeRelativePath(value) {
  if (typeof value !== "string" || !value || value.length > 1024 ||
      value.startsWith("/") || value.includes("\\") || value.includes("\0") || value.includes(":") || /[\u0001-\u001f\u007f]/.test(value)) {
    throw new Error("Manifest path must be a bounded relative POSIX path.");
  }
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) {
    throw new Error("Manifest path contains an unsafe segment.");
  }
  return value;
}

async function hashFile(filePath) {
  const hash = crypto.createHash("sha256");
  let size = 0;
  for await (const chunk of fs.createReadStream(filePath)) {
    size += chunk.length;
    hash.update(chunk);
  }
  return { size, sha256: hash.digest("hex") };
}

function listRegularFiles(root) {
  const absoluteRoot = path.resolve(root);
  const rootStat = fs.lstatSync(absoluteRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error("Extracted artifact root must be a real directory.");
  }
  const files = [];
  function walk(directory, prefix) {
    for (const name of fs.readdirSync(directory).sort()) {
      const absolute = path.join(directory, name);
      const relative = prefix ? prefix + "/" + name : name;
      safeRelativePath(relative);
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) {
        throw new Error("Extracted artifact contains a symbolic link: " + relative);
      }
      if (stat.isDirectory()) {
        walk(absolute, relative);
      } else if (stat.isFile()) {
        if (relative !== MANIFEST_NAME) files.push(relative);
      } else {
        throw new Error("Extracted artifact contains a non-regular entry: " + relative);
      }
    }
  }
  walk(absoluteRoot, "");
  return files.sort();
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      Object.keys(manifest).sort().join(",") !== "algorithm,files,schemaVersion" ||
      manifest.schemaVersion !== 1 || manifest.algorithm !== "sha256" || !Array.isArray(manifest.files)) {
    throw new Error("Artifact manifest does not satisfy the strict version 1 contract.");
  }
  let previous = "";
  const seen = new Set();
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        Object.keys(entry).sort().join(",") !== "path,sha256,size") {
      throw new Error("Artifact manifest entry has invalid fields.");
    }
    safeRelativePath(entry.path);
    if (entry.path === MANIFEST_NAME || seen.has(entry.path) || (previous && previous >= entry.path)) {
      throw new Error("Manifest paths must be unique and strictly sorted.");
    }
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 ||
        typeof entry.sha256 !== "string" || !DIGEST_PATTERN.test(entry.sha256)) {
      throw new Error("Manifest entry has an invalid size or SHA-256 digest.");
    }
    seen.add(entry.path);
    previous = entry.path;
  }
  return manifest;
}

function normalizeExpectedDigest(value) {
  if (typeof value !== "string") throw new Error("Expected GitHub artifact SHA-256 digest is required.");
  const digest = value.startsWith("sha256:") ? value.slice(7) : value;
  if (!DIGEST_PATTERN.test(digest)) throw new Error("Expected artifact digest must be sha256:<64 lowercase hex characters>.");
  return digest;
}

async function verifyArtifact({ artifactDirectory, archivePath, expectedArchiveSha256 }) {
  if (typeof artifactDirectory !== "string" || !artifactDirectory ||
      typeof archivePath !== "string" || !archivePath) {
    throw new Error("Extracted artifact directory and downloaded ZIP path are required.");
  }
  const expectedDigest = normalizeExpectedDigest(expectedArchiveSha256);
  const root = path.resolve(artifactDirectory);
  const archive = path.resolve(archivePath);
  assertRegularFile(archive, "Downloaded artifact ZIP");

  const manifestPath = path.join(root, MANIFEST_NAME);
  assertRegularFile(manifestPath, "Artifact manifest");
  let manifest;
  try {
    manifest = validateManifest(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
  } catch (error) {
    throw new Error("Cannot validate artifact manifest: " + error.message);
  }

  const actualPaths = listRegularFiles(root);
  const expectedPaths = manifest.files.map(entry => entry.path);
  if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) {
    throw new Error("Extracted artifact inventory does not match SHA256SUMS.json.");
  }

  for (const entry of manifest.files) {
    const target = path.resolve(root, ...entry.path.split("/"));
    const relative = path.relative(root, target);
    if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error("Manifest path escaped the extracted artifact root: " + entry.path);
    }
    const actual = await hashFile(target);
    if (actual.size !== entry.size || actual.sha256 !== entry.sha256) {
      throw new Error("Artifact size or SHA-256 mismatch: " + entry.path);
    }
  }

  const archiveDigest = await hashFile(archive);
  if (archiveDigest.sha256 !== expectedDigest) {
    throw new Error("Downloaded ZIP SHA-256 does not match the GitHub artifact API digest.");
  }
  return {
    ok: true,
    manifestSchemaVersion: manifest.schemaVersion,
    fileCount: manifest.files.length,
    archiveSha256: archiveDigest.sha256,
    archiveSize: archiveDigest.size
  };
}

async function main(args = process.argv.slice(2)) {
  if (args.length !== 3) {
    throw new Error("Usage: node scripts/agent-workspace/verify-artifact.js <extracted-directory> <artifact.zip> <github-api-sha256-digest>");
  }
  const result = await verifyArtifact({
    artifactDirectory: args[0],
    archivePath: args[1],
    expectedArchiveSha256: args[2]
  });
  process.stdout.write(JSON.stringify(result) + "\n");
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(String(error.message || error) + "\n");
    process.exitCode = 1;
  });
}

module.exports = { safeRelativePath, validateManifest, normalizeExpectedDigest, hashFile, verifyArtifact };
