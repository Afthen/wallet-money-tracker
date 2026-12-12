#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repositoryRoot = path.resolve(__dirname, "..");
const defaultOutput = path.join(repositoryRoot, "_site");
const outputDirectory = path.resolve(process.argv[2] || defaultOutput);
const relativeToTemp = path.relative(os.tmpdir(), outputDirectory);
const outputContainsRepository = outputDirectory === repositoryRoot || repositoryRoot.startsWith(outputDirectory + path.sep);

if (outputContainsRepository) {
  throw new Error("Pages output must not be the repository root or an ancestor of it.");
}
if (outputDirectory !== defaultOutput && (relativeToTemp === ".." || relativeToTemp.startsWith(".." + path.sep) || path.isAbsolute(relativeToTemp))) {
  throw new Error("Custom Pages output must be inside the operating-system temporary directory.");
}
if (fs.existsSync(outputDirectory)) {
  if (outputDirectory !== defaultOutput) {
    throw new Error("Custom Pages output directory must not already exist.");
  }
  fs.rmSync(outputDirectory, { recursive: true, force: true });
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(repositoryRoot, "agent-repo.json"), "utf8"));
} catch (error) {
  throw new Error("Cannot read agent-repo.json Pages allowlist: " + error.message);
}

const files = manifest.pages && manifest.pages.assets;
if (!Array.isArray(files) || files.length === 0) {
  throw new Error("agent-repo.json pages.assets must be a non-empty array.");
}
const seen = new Set();
for (const relativePath of files) {
  const segments = typeof relativePath === "string" ? relativePath.split("/") : [];
  if (!relativePath || path.isAbsolute(relativePath) || relativePath.includes("\\") ||
      segments.some(segment => !segment || segment === "." || segment === "..")) {
    throw new Error("Unsafe Pages asset path: " + relativePath);
  }
  if (seen.has(relativePath)) throw new Error("Duplicate Pages asset path: " + relativePath);
  seen.add(relativePath);
  if (relativePath === "agent-repo.json" || relativePath === "AGENTS.md" ||
      relativePath === "AGENTS.index.json" || relativePath === "CORE_RULES.md" ||
      relativePath === "README.md" || relativePath === "existing-google-sheets-wallet-money-tracker-formula.txt" ||
      [".github/", "src/", "tests/", "scripts/", "types/", "node_modules/", "_site/"].some(prefix => relativePath.startsWith(prefix))) {
    throw new Error("Repository-only or private path cannot be published: " + relativePath);
  }
}

for (const relativePath of files) {
  const source = path.join(repositoryRoot, relativePath);
  if (!fs.lstatSync(source).isFile()) {
    throw new Error("Required Pages asset is not a file: " + relativePath);
  }
}

for (const relativePath of files) {
  const source = path.join(repositoryRoot, relativePath);
  const destination = path.join(outputDirectory, relativePath);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

process.stdout.write("Prepared allowlisted Pages artifact: " + files.length + " files in " + outputDirectory + "\n");
