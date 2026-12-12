#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repositoryRoot = path.resolve(__dirname, "..");
const defaultOutput = path.join(repositoryRoot, "_site");
const outputDirectory = path.resolve(process.argv[2] || defaultOutput);
const relativeToRoot = path.relative(repositoryRoot, outputDirectory);
const relativeToTemp = path.relative(os.tmpdir(), outputDirectory);

const outputContainsRepository = outputDirectory === repositoryRoot || repositoryRoot.startsWith(outputDirectory + path.sep);\nif (outputContainsRepository) {
  throw new Error("Pages output must not be the repository root or an ancestor of it.");
}
if (outputDirectory !== defaultOutput && (relativeToTemp === ".." || relativeToTemp.startsWith(`..${path.sep}`) || path.isAbsolute(relativeToTemp))) {
  throw new Error("Custom Pages output must be inside the operating-system temporary directory.");
}
if (fs.existsSync(outputDirectory)) {
  if (outputDirectory !== defaultOutput) {
    throw new Error("Custom Pages output directory must not already exist.");
  }
  fs.rmSync(outputDirectory, { recursive: true, force: true });
}

const files = [
  "index.html",
  "manifest.json",
  "service-worker.js",
  "css/app.css",
  "js/app.js",
  "js/domain.js",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png"
];

for (const relativePath of files) {
  const source = path.join(repositoryRoot, relativePath);
  if (!fs.statSync(source).isFile()) {
    throw new Error(`Required Pages asset is not a file: ${relativePath}`);
  }
}

for (const relativePath of files) {
  const source = path.join(repositoryRoot, relativePath);
  const destination = path.join(outputDirectory, relativePath);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(source, destination);
}

process.stdout.write("Prepared allowlisted Pages artifact: " + files.length + " files in " + outputDirectory + "\n");
