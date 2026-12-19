"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const workflowPath = ".github/workflows/deploy-pages.yml";

test("Pages deployment covers registered assets and future TypeScript source/config additions", () => {
  const workflow = fs.readFileSync(path.join(root, workflowPath), "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-repo.json"), "utf8"));
  const push = workflow.match(/^  push:\n(.*?)(?=^  workflow_dispatch:|^permissions:)/ms);
  assert.ok(push, "main push trigger must be declared");
  assert.equal(push[1].includes(workflowPath), true, "Pages workflow changes must trigger deployment");
  assert.match(push[1], /branches:\s*\[main\]/);
  const pathsBlock = push[1].match(/^    paths:\n((?:^      - .*\n)+)/ms);
  assert.ok(pathsBlock, "push trigger must be path-filtered");
  const watched = new Set(pathsBlock[1].split("\n").map(line => {
    const match = line.match(/^      - ['"]?([^'"]+)['"]?$/);
    return match && match[1];
  }).filter(Boolean));

  const expected = [...new Set([...manifest.pages.buildInputs, ...manifest.pages.assets])].sort();
  assert.ok(watched.has(".github/workflows/deploy-pages.yml"), "Pages workflow changes must trigger deployment.");
  for (const pattern of ["src/**/*.ts", "types/**/*.ts", "**/tsconfig*.json"]) {
    assert.ok(watched.has(pattern), "TypeScript deployment trigger is missing: " + pattern);
  }
  const isCovered = (input, pattern) => {
    if (pattern === "src/**/*.ts") return input.startsWith("src/") && input.endsWith(".ts");
    if (pattern === "types/**/*.ts") return input.startsWith("types/") && input.endsWith(".ts");
    if (pattern === "**/tsconfig*.json") return /^(?:.*\/)?tsconfig.*\.json$/.test(input);
    return input === pattern;
  };
  for (const input of expected) {
    assert.ok([...watched].some(pattern => isCovered(input, pattern)), "Pages input is not covered: " + input);
  }
  for (const pattern of watched) {
    assert.ok(expected.some(input => isCovered(input, pattern)) ||
      ["src/**/*.ts", "types/**/*.ts", "**/tsconfig*.json", ".github/workflows/deploy-pages.yml"].includes(pattern),
      "Unexpected deployment path pattern: " + pattern);
  }
  const nodeSetup = workflow.indexOf("      - name: Set up Node.js");
  const dependencyInstall = workflow.indexOf("      - name: Install locked build dependencies\\n        run: npm ci", nodeSetup);
  const typeCompile = workflow.indexOf("      - name: Compile TypeScript browser sources", nodeSetup);
  assert.ok(nodeSetup >= 0 && dependencyInstall > nodeSetup && typeCompile > dependencyInstall,
    "Pages must install lockfile-pinned compiler dependencies before compiling TypeScript");
  assert.match(workflow, /^  workflow_dispatch:\\s*$/m, "manual deployment must remain available");
});

test("Pages upload and deploy use the same per-run-attempt artifact identity", () => {
  const workflow = fs.readFileSync(path.join(root, workflowPath), "utf8");
  const identity = "github-pages-\u0024{{ github.run_id }}-\u0024{{ github.run_attempt }}";
  assert.ok(workflow.includes("name: " + identity), "upload action must use a unique run/attempt name");
  assert.ok(workflow.includes("artifact_name: " + identity), "deploy action must select that exact artifact");
  assert.equal((workflow.match(new RegExp("^ {10}name: github-pages-", "gm")) || []).length, 1);
  assert.equal((workflow.match(/artifact_name: github-pages-/g) || []).length, 1);
});
