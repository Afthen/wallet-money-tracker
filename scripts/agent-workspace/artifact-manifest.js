"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const MANIFEST_NAME = "SHA256SUMS.json";
const MANIFEST_SCHEMA_VERSION = 1;

function safeRelativePath(value) {
  if (typeof value !== "string" || !value || value.length > 1024 ||
      value.startsWith("/") || value.includes("\\") || value.includes("\0")) {
    throw new Error("Manifest path must be a bounded relative POSIX path.");
  }
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) {
    throw new Error("Manifest path contains an unsafe segment.");
  }
  return value;
}

function digestFile(file) {
  const hash = crypto.createHash("sha256");
  const bytes = fs.readFileSync(file);
  hash.update(bytes);
  return { size: bytes.length, sha256: hash.digest("hex") };
}

function comparePaths(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function listFiles(root) {
  const absoluteRoot = path.resolve(root);
  const rootStat = fs.lstatSync(absoluteRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("Artifact output root must be a real directory.");
  }
  const found = [];
  function walk(directory, prefix) {
    for (const entry of fs.readdirSync(directory).sort()) {
      const absolute = path.join(directory, entry);
      const relative = prefix ? prefix + "/" + entry : entry;
      const stat = fs.lstatSync(absolute);
      if (stat.isSymbolicLink()) throw new Error("Artifact output contains a symbolic link: " + relative);
      if (stat.isDirectory()) {
        walk(absolute, relative);
      } else if (stat.isFile()) {
        if (relative !== MANIFEST_NAME) found.push({ path: safeRelativePath(relative), ...digestFile(absolute) });
      } else {
        throw new Error("Artifact output contains a non-regular file: " + relative);
      }
    }
  }
  walk(absoluteRoot, "");
  return found.sort((a, b) => comparePaths(a.path, b.path));
}

function createManifest(root) {
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    algorithm: "sha256",
    files: listFiles(root)
  };
}

function writeManifest(root) {
  const absoluteRoot = path.resolve(root);
  const manifestPath = path.join(absoluteRoot, MANIFEST_NAME);
  try {
    const stat = fs.lstatSync(manifestPath);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("Existing manifest path is not a regular file.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const manifest = createManifest(absoluteRoot);
  const temporaryPath = path.join(absoluteRoot, "." + MANIFEST_NAME + ".tmp");
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
    fs.renameSync(temporaryPath, manifestPath);
    verifyManifest(absoluteRoot);
  } catch (error) {
    try { fs.rmSync(temporaryPath, { force: true }); } catch {}
    throw error;
  }
  return manifest;
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
      manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION || manifest.algorithm !== "sha256" ||
      Object.keys(manifest).sort().join(",") !== "algorithm,files,schemaVersion" || !Array.isArray(manifest.files)) {
    throw new Error("Artifact manifest does not satisfy schema version 1.");
  }
  const seen = new Set();
  let previous = "";
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
        Object.keys(entry).sort().join(",") !== "path,sha256,size") {
      throw new Error("Artifact manifest entry has invalid fields.");
    }
    safeRelativePath(entry.path);
    if (entry.path === MANIFEST_NAME || seen.has(entry.path) || (previous && previous >= entry.path)) {
      throw new Error("Artifact manifest paths must be unique and strictly sorted.");
    }
    if (!Number.isSafeInteger(entry.size) || entry.size < 0 ||
        typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new Error("Artifact manifest entry has an invalid size or SHA-256 digest.");
    }
    seen.add(entry.path);
    previous = entry.path;
  }
  return manifest;
}

function resolveRegularFile(root, relative) {
  const absoluteRoot = path.resolve(root);
  const safePath = safeRelativePath(relative);
  const segments = safePath.split("/");
  let current = absoluteRoot;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error("Manifest target contains a symbolic link: " + safePath);
    if (index < segments.length - 1 && !stat.isDirectory()) {
      throw new Error("Manifest target has a non-directory parent: " + safePath);
    }
    if (index === segments.length - 1 && !stat.isFile()) {
      throw new Error("Manifest target is not a regular file: " + safePath);
    }
  }
  const relativeToRoot = path.relative(absoluteRoot, current);
  if (!relativeToRoot || relativeToRoot.startsWith(".." + path.sep) || path.isAbsolute(relativeToRoot)) {
    throw new Error("Manifest target escaped the artifact output root.");
  }
  return current;
}

function verifyManifest(root, suppliedManifest) {
  const absoluteRoot = path.resolve(root);
  const manifestPath = path.join(absoluteRoot, MANIFEST_NAME);
  const manifest = validateManifest(suppliedManifest || JSON.parse(fs.readFileSync(manifestPath, "utf8")));
  const actual = listFiles(absoluteRoot);
  const expectedPaths = manifest.files.map(entry => entry.path);
  const actualPaths = actual.map(entry => entry.path);
  if (JSON.stringify(actualPaths) !== JSON.stringify(expectedPaths)) {
    throw new Error("Artifact file inventory does not match the manifest.");
  }
  for (const entry of manifest.files) {
    const file = resolveRegularFile(absoluteRoot, entry.path);
    const actualDigest = digestFile(file);
    if (actualDigest.size !== entry.size || actualDigest.sha256 !== entry.sha256) {
      throw new Error("Artifact size or SHA-256 mismatch: " + entry.path);
    }
  }
  return { valid: true, fileCount: manifest.files.length };
}

if (require.main === module) {
  try {
    const mode = process.argv[2] || "write";
    const root = process.argv[3] || process.env.AGENT_WORKSPACE_OUTPUT;
    if (!root) throw new Error("Artifact output directory is required.");
    if (mode === "write") {
      const manifest = writeManifest(root);
      process.stdout.write("Wrote artifact integrity manifest for " + manifest.files.length + " files.\n");
    } else if (mode === "verify") {
      const result = verifyManifest(root);
      process.stdout.write("Verified " + result.fileCount + " artifact files.\n");
    } else {
      throw new Error("Mode must be write or verify.");
    }
  } catch (error) {
    process.stderr.write(String(error.message || error) + "\n");
    process.exitCode = 1;
  }
}

module.exports = { MANIFEST_NAME, safeRelativePath, listFiles, createManifest, writeManifest, validateManifest, verifyManifest };
