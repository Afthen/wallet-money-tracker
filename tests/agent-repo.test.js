const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { validateAgentRepository } = require("../scripts/validate-agent-repo");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "agent-repo.json"), "utf8"));

test("machine-readable repository contract matches the current repository", () => {
  assert.deepEqual(validateAgentRepository(root, manifest), []);
});

test("rejects an unsupported contract schema version", () => {
  const changed = structuredClone(manifest);
  changed.schemaVersion = 2;
  assert.ok(validateAgentRepository(root, changed).some(error => error.includes("schemaVersion")));
});

test("detects stale npm command declarations", () => {
  const changed = structuredClone(manifest);
  changed.commands.e2e = "missing:e2e";
  assert.ok(validateAgentRepository(root, changed).some(error => error.includes("missing:e2e")));
});

test("detects missing or duplicated generated artifact declarations", () => {
  const missing = structuredClone(manifest);
  missing.generatedArtifacts[0].source = "src/not-a-real-source.ts";
  assert.ok(validateAgentRepository(root, missing).some(error => error.includes("src/not-a-real-source.ts")));

  const duplicated = structuredClone(manifest);
  duplicated.generatedArtifacts.push(structuredClone(duplicated.generatedArtifacts[0]));
  assert.ok(validateAgentRepository(root, duplicated).some(error => error.includes("duplicates source")));
  assert.ok(validateAgentRepository(root, duplicated).some(error => error.includes("duplicates output")));
});

test("detects generated artifact mappings that drift from TypeScript configuration", () => {
  const changed = structuredClone(manifest);
  changed.generatedArtifacts[0].output = "js/stale-output.js";
  assert.ok(validateAgentRepository(root, changed).some(error => error.includes("compilerOptions.outFile")));

  const missingSource = structuredClone(manifest);
  missingSource.generatedArtifacts[0].source = "src/other-source.ts";
  assert.ok(validateAgentRepository(root, missingSource).some(error => error.includes("not listed")));
});

test("detects verification entries that point to undeclared commands", () => {
  const changed = structuredClone(manifest);
  changed.verification[0].command = "notDeclared";
  assert.ok(validateAgentRepository(root, changed).some(error => error.includes("reference a key in commands")));
});

test("agent operating instructions discover the executable repository contract", () => {
  const instructions = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
  assert.match(instructions, /agent-repo\.json/);
  assert.match(instructions, /npm run validate:agent/);
});

test("agent repository contract validator is a required CI gate", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "test.yml"), "utf8");
  assert.match(workflow, /name: Validate agent repository contract/);
  assert.match(workflow, /run: npm run validate:agent/);
});

test("rejects absolute and parent-traversal artifact paths", () => {
  const traversal = structuredClone(manifest);
  traversal.generatedArtifacts[0].source = "../../outside.ts";
  assert.ok(validateAgentRepository(root, traversal).some(error => error.includes("source must be a repository-relative path")));

  const absolute = structuredClone(manifest);
  absolute.generatedArtifacts[0].tsconfig = path.resolve(root, "tsconfig.build.json");
  assert.ok(validateAgentRepository(root, absolute).some(error => error.includes("tsconfig must be a repository-relative path")));
});
