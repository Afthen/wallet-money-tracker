#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const REQUIRED_COMMANDS = ["test", "e2e", "typecheck", "buildTypes", "buildPages", "validateAgent", "validateAgentTasks", "auditBranches"];
const REQUIRED_REPOSITORY_FIELDS = ["defaultBranch", "delivery", "runtime", "persistence", "transactionDataTransport"];
const REQUIRED_CI_FILES = [
  ".github/workflows/test.yml", "AGENTS.md", "agent-repo.json", "package.json",
  "scripts/validate-agent-repo.js", "tests/agent-repo.test.js", "tests/ci-install.test.js",
  "tests/data-validation.test.js", "tests/movement-form.test.js", "tests/view-rendering.test.js",
  "tests/browser.e2e.js",
  ".github/workflows/agent-task-graph.yml",
  "schemas/agent-task.v1.schema.json",
  "scripts/validate-agent-task-graph.js",
  "tests/agent-task-graph.test.js",
  ".github/workflows/branch-lifecycle-audit.yml",
  "scripts/branch-lifecycle-report.js",
  "tests/branch-lifecycle-report.test.js",
  "docs/agent-workspace.md",
  ".github/workflows/agent-workspace.yml",
  "scripts/agent-workspace/request.js",
  "scripts/agent-workspace/execute.js",
  "scripts/agent-workspace/create-checkpoint.js",
  "scripts/agent-workspace/verify-checkpoint.js",
  "schemas/agent-workspace/request.v1.schema.json",
  "schemas/agent-workspace/result.v1.schema.json",
  "schemas/agent-workspace/checkpoint.v1.schema.json",
  "tests/agent-workspace-checkpoint.test.js",
  ".github/workflows/ui-quality.yml",
  ".htmlvalidate.json",
  ".stylelintrc.json",
  "scripts/ui-quality/install-tools.js",
  "scripts/ui-quality/markup.js",
  "scripts/ui-quality/accessibility.js",
  "scripts/ui-quality/geometry.js",
  "scripts/ui-quality/visual.js",
  "scripts/ui-quality/lighthouse.js",
  "tests/ui-quality/quality-contract.test.js",
  "tests/ui-quality/lighthouse-budgets.json",
  "tests/ui-quality/visual-baseline.json",
  "src/transaction-controller.ts",
  "js/transaction-controller.js",
  "tests/transaction-controller.test.js",
  "tsconfig.transaction-controller.json",
  "types/transaction-controller.d.ts"
];
const REQUIRED_PAGE_ASSETS = [
  "index.html", "manifest.json", "service-worker.js", "css/app.css", "js/ui-controller.js", "js/reconciliation-controller.js", "js/transaction-controller.js", "js/app.js",
  "icons/icon.svg", "icons/icon-192.png", "icons/icon-512.png"
];
const FORBIDDEN_PAGE_PATHS = new Set([
  "AGENTS.md", "AGENTS.index.json", "CORE_RULES.md", "README.md", "agent-repo.json",
  "package.json", "package-lock.json", "existing-google-sheets-wallet-money-tracker-formula.txt"
]);
const FORBIDDEN_PAGE_PREFIXES = [".github/", "src/", "tests/", "scripts/", "types/", "node_modules/", "_site/"];

function validateAgentRepository(rootDirectory, manifest) {
  const errors = [];
  const root = path.resolve(rootDirectory);
  const resolveRepositoryPath = relativePath => {
    if (typeof relativePath !== "string" || relativePath.length === 0 || path.isAbsolute(relativePath) || relativePath.includes("\\\\")) return null;
    const resolved = path.resolve(root, relativePath);
    return resolved === root || resolved.startsWith(root + path.sep) ? resolved : null;
  };
  const exists = relativePath => {
    const resolved = resolveRepositoryPath(relativePath);
    return resolved !== null && fs.existsSync(resolved);
  };
  const isSafeRelativePath = relativePath =>
    typeof relativePath === "string" && relativePath.length > 0 &&
    !relativePath.startsWith("/") && !relativePath.includes("\\\\") &&
    relativePath.split("/").every(segment => segment && segment !== "." && segment !== "..") &&
    resolveRepositoryPath(relativePath) !== null;
  const validatePathList = (value, label, { mustExist = false, pageAssets = false } = {}) => {
    if (!Array.isArray(value) || value.length === 0) {
      errors.push(label + " must be a non-empty array.");
      return [];
    }
    const seen = new Set();
    for (const [index, item] of value.entries()) {
      const prefix = label + "[" + index + "]";
      if (!isSafeRelativePath(item)) {
        errors.push(prefix + " must be a safe repository-relative path.");
        continue;
      }
      if (seen.has(item)) errors.push(label + " contains duplicate path: " + item);
      seen.add(item);
      const resolved = resolveRepositoryPath(item);
      if (mustExist && (resolved === null || !fs.existsSync(resolved))) {
        errors.push(prefix + " file does not exist: " + item);
      }
      if (pageAssets) {
        if (FORBIDDEN_PAGE_PATHS.has(item) || FORBIDDEN_PAGE_PREFIXES.some(forbidden => item.startsWith(forbidden))) {
          errors.push(prefix + " is a forbidden repository-only or private path: " + item);
        }
        if (resolved !== null && fs.existsSync(resolved) && !fs.lstatSync(resolved).isFile()) {
          errors.push(prefix + " must reference a regular file: " + item);
        }
      }
    }
    return value.filter(isSafeRelativePath);
  };
  const packagePath = path.join(root, "package.json");
  let packageJson;

  try {
    packageJson = JSON.parse(fs.readFileSync(packagePath, "utf8"));
  } catch (error) {
    return ["Cannot read package.json: " + error.message];
  }

  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return ["agent-repo.json must contain a JSON object."];
  }
  if (manifest.schemaVersion !== 1) errors.push("schemaVersion must be 1.");

  const repository = manifest.repository;
  if (!repository || typeof repository !== "object" || Array.isArray(repository)) {
    errors.push("repository must be an object.");
  } else {
    for (const field of REQUIRED_REPOSITORY_FIELDS) {
      if (typeof repository[field] !== "string" || repository[field].length === 0) {
        errors.push("repository." + field + " must be a non-empty string.");
      }
    }
  }

  const commands = manifest.commands;
  if (!commands || typeof commands !== "object" || Array.isArray(commands)) {
    errors.push("commands must be an object.");
  } else {
    for (const key of REQUIRED_COMMANDS) {
      const scriptName = commands[key];
      if (typeof scriptName !== "string" || scriptName.length === 0) {
        errors.push("commands." + key + " must name an npm script.");
      } else if (!packageJson.scripts || typeof packageJson.scripts[scriptName] !== "string") {
        errors.push("commands." + key + " references missing package.json script: " + scriptName);
      }
    }
  }

  if (!Array.isArray(manifest.generatedArtifacts) || manifest.generatedArtifacts.length === 0) {
    errors.push("generatedArtifacts must be a non-empty array.");
  } else {
    const seenSources = new Set();
    const seenOutputs = new Set();
    for (const [index, artifact] of manifest.generatedArtifacts.entries()) {
      const prefix = "generatedArtifacts[" + index + "]";
      if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
        errors.push(prefix + " must be an object.");
        continue;
      }
      for (const field of ["source", "output", "buildScript", "tsconfig"]) {
        if (typeof artifact[field] !== "string" || artifact[field].length === 0) {
          errors.push(prefix + "." + field + " must be a non-empty string.");
        }
      }
      if (typeof artifact.source === "string") {
        if (resolveRepositoryPath(artifact.source) === null) {
          errors.push(prefix + ".source must be a repository-relative path.");
        } else {
          if (seenSources.has(artifact.source)) errors.push(prefix + " duplicates source: " + artifact.source);
          seenSources.add(artifact.source);
          if (!exists(artifact.source)) errors.push(prefix + " source file does not exist: " + artifact.source);
        }
      }
      if (typeof artifact.output === "string") {
        if (resolveRepositoryPath(artifact.output) === null) {
          errors.push(prefix + ".output must be a repository-relative path.");
        } else {
          if (seenOutputs.has(artifact.output)) errors.push(prefix + " duplicates output: " + artifact.output);
          seenOutputs.add(artifact.output);
          if (!exists(artifact.output)) errors.push(prefix + " generated output does not exist: " + artifact.output);
        }
      }
      if (typeof artifact.buildScript === "string" &&
          (!packageJson.scripts || typeof packageJson.scripts[artifact.buildScript] !== "string")) {
        errors.push(prefix + " references missing build script: " + artifact.buildScript);
      }
      if (typeof artifact.tsconfig === "string") {
        const configPath = resolveRepositoryPath(artifact.tsconfig);
        if (configPath === null) {
          errors.push(prefix + ".tsconfig must be a repository-relative path.");
        } else {
          try {
            const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
            const options = config.compilerOptions || {};
            let expectedOutput = null;
            if (typeof options.outFile === "string") {
              expectedOutput = options.outFile;
            } else if (typeof options.rootDir === "string" && typeof options.outDir === "string") {
              const relativeSource = path.posix.relative(options.rootDir.replace(/\\\\/g, "/"), artifact.source.replace(/\\\\/g, "/"));
              if (!relativeSource.startsWith("..") && !path.isAbsolute(relativeSource)) {
                expectedOutput = path.posix.join(options.outDir.replace(/\\\\/g, "/"), relativeSource.replace(/\\\\/g, "/").replace(/\\.tsx?$/i, ".js"));
              }
            }
            if (expectedOutput !== artifact.output) {
              errors.push(prefix + " output does not match " + artifact.tsconfig + " compiler output mapping.");
            }
            if (!Array.isArray(config.files) || !config.files.includes(artifact.source)) {
              errors.push(prefix + " source is not listed in " + artifact.tsconfig + " files.");
            }
          } catch (error) {
            errors.push(prefix + " cannot validate TypeScript config " + artifact.tsconfig + ": " + error.message);
          }
        }
      }
    }
  }

  const ci = manifest.ci;
  if (!ci || typeof ci !== "object" || Array.isArray(ci)) {
    errors.push("ci must be an object.");
  } else {
    const requiredFiles = validatePathList(ci.requiredFiles, "ci.requiredFiles", { mustExist: true });
    const optionalFiles = validatePathList(ci.optionalFiles, "ci.optionalFiles");
    const requiredSet = new Set(requiredFiles);
    const declaredFiles = new Set([...requiredFiles, ...optionalFiles]);
    for (const file of optionalFiles) {
      if (requiredSet.has(file)) errors.push("ci path is declared as both required and optional: " + file);
    }
    for (const file of REQUIRED_CI_FILES) {
      if (!requiredSet.has(file)) errors.push("ci.requiredFiles must include " + file + ".");
    }
    const collectNodeTests = directory => {
      if (!fs.existsSync(directory)) return [];
      return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) return collectNodeTests(absolute);
        if (entry.isFile() && entry.name.endsWith(".test.js")) {
          return [path.relative(root, absolute).split(path.sep).join("/")];
        }
        return [];
      });
    };
    for (const testFile of collectNodeTests(path.join(root, "tests"))) {
      if (!declaredFiles.has(testFile)) {
        errors.push("ci.requiredFiles or ci.optionalFiles must include discovered Node test: " + testFile + ".");
      }
    }
  }

  const pages = manifest.pages;
  if (!pages || typeof pages !== "object" || Array.isArray(pages)) {
    errors.push("pages must be an object.");
  } else {
    const buildInputs = validatePathList(pages.buildInputs, "pages.buildInputs", { mustExist: true });
    const pageAssets = validatePathList(pages.assets, "pages.assets", { mustExist: true, pageAssets: true });
    for (const required of ["package.json", "scripts/build-pages-site.js"]) {
      if (!buildInputs.includes(required)) errors.push("pages.buildInputs must include " + required + ".");
    }
    for (const required of REQUIRED_PAGE_ASSETS) {
      if (!pageAssets.includes(required)) errors.push("pages.assets must include " + required + ".");
    }
    for (const artifact of Array.isArray(manifest.generatedArtifacts) ? manifest.generatedArtifacts : []) {
      if (artifact && typeof artifact.output === "string" && !pageAssets.includes(artifact.output)) {
        errors.push("pages.assets must include generated browser output: " + artifact.output + ".");
      }
    }
  }

  if (!Array.isArray(manifest.verification) || manifest.verification.length === 0) {
    errors.push("verification must be a non-empty array.");
  } else {
    const seenIds = new Set();
    for (const [index, check] of manifest.verification.entries()) {
      const prefix = "verification[" + index + "]";
      if (!check || typeof check !== "object" || Array.isArray(check)) {
        errors.push(prefix + " must be an object.");
        continue;
      }
      if (typeof check.id !== "string" || check.id.length === 0) {
        errors.push(prefix + ".id must be a non-empty string.");
      } else {
        if (seenIds.has(check.id)) errors.push(prefix + " duplicates verification id: " + check.id);
        seenIds.add(check.id);
      }
      if (typeof check.command !== "string" || !commands || typeof commands[check.command] !== "string") {
        errors.push(prefix + ".command must reference a key in commands.");
      }
      if (typeof check.scope !== "string" || check.scope.length === 0) {
        errors.push(prefix + ".scope must be a non-empty string.");
      }
    }
  }

  return errors;
}

function main() {
  const root = path.resolve(__dirname, "..");
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-repo.json"), "utf8"));
  } catch (error) {
    process.stderr.write(JSON.stringify({ ok: false, errors: ["Cannot read agent-repo.json: " + error.message] }) + "\n");
    process.exitCode = 1;
    return;
  }

  const errors = validateAgentRepository(root, manifest);
  const result = {
    ok: errors.length === 0,
    schemaVersion: manifest && manifest.schemaVersion,
    commandsChecked: REQUIRED_COMMANDS.length,
    generatedArtifactsChecked: Array.isArray(manifest && manifest.generatedArtifacts) ? manifest.generatedArtifacts.length : 0,
    verificationChecks: Array.isArray(manifest && manifest.verification) ? manifest.verification.length : 0,
    errors
  };
  process.stdout.write(JSON.stringify(result) + "\n");
  if (errors.length > 0) process.exitCode = 1;
}

if (require.main === module) main();

module.exports = { validateAgentRepository };
