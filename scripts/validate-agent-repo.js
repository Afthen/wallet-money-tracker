#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const REQUIRED_COMMANDS = ["test", "e2e", "typecheck", "buildTypes", "buildPages", "validateAgent"];
const REQUIRED_REPOSITORY_FIELDS = ["defaultBranch", "delivery", "runtime", "persistence", "transactionDataTransport"];

function validateAgentRepository(rootDirectory, manifest) {
  const errors = [];
  const root = path.resolve(rootDirectory);
  const resolveRepositoryPath = relativePath => {
    if (typeof relativePath !== "string" || relativePath.length === 0 || path.isAbsolute(relativePath)) return null;
    const resolved = path.resolve(root, relativePath);
    return resolved === root || resolved.startsWith(root + path.sep) ? resolved : null;
  };
  const exists = relativePath => {
    const resolved = resolveRepositoryPath(relativePath);
    return resolved !== null && fs.existsSync(resolved);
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
            if (config.compilerOptions?.outFile !== artifact.output) {
              errors.push(prefix + " output does not match " + artifact.tsconfig + " compilerOptions.outFile.");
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
