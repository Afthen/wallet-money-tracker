const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const installer = path.join(__dirname, "..", "scripts", "ci-install-dependencies.sh");
const pagesBuilder = path.join(__dirname, "..", "scripts", "build-pages-site.js");

function invokeInstaller({ lockfile = false, event, ref }) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-ci-install-"));
  const bin = path.join(directory, "bin");
  const capture = path.join(directory, "npm-args.txt");
  fs.mkdirSync(bin);
  const fakeNpm = path.join(bin, "npm");
  fs.writeFileSync(fakeNpm, '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$CAPTURE_NPM_ARGS"\n');
  fs.chmodSync(fakeNpm, 0o755);
  if (lockfile) fs.writeFileSync(path.join(directory, "package-lock.json"), "{}");
  const result = spawnSync("bash", [installer], {
    cwd: directory,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CAPTURE_NPM_ARGS: capture,
      GITHUB_EVENT_NAME: event,
      GITHUB_REF: ref
    }
  });
  const args = fs.existsSync(capture) ? fs.readFileSync(capture, "utf8").trim().split("\n") : [];
  fs.rmSync(directory, { recursive: true, force: true });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, args };
}

test("uses npm ci whenever a lockfile is present", () => {
  for (const [event, ref] of [
    ["pull_request", "refs/pull/71/merge"],
    ["push", "refs/heads/main"],
    ["push", "refs/heads/app-foundation"]
  ]) {
    assert.deepEqual(invokeInstaller({ lockfile: true, event, ref }).args, ["ci"]);
  }
});

test("allows npm install only for a lockfile-less app-foundation push", () => {
  const result = invokeInstaller({
    event: "push",
    ref: "refs/heads/app-foundation"
  });
  assert.equal(result.status, 0);
  assert.deepEqual(result.args, ["install"]);
});

test("fails closed when a lockfile is missing on main", () => {
  const result = invokeInstaller({ event: "push", ref: "refs/heads/main" });
  assert.notEqual(result.status, 0);
  assert.deepEqual(result.args, []);
});

test("fails closed when a lockfile is missing on a pull request", () => {
  const result = invokeInstaller({ event: "pull_request", ref: "refs/pull/71/merge" });
  assert.notEqual(result.status, 0);
  assert.deepEqual(result.args, []);
});

test("fails closed for workflow dispatch even on app-foundation", () => {
  const result = invokeInstaller({
    event: "workflow_dispatch",
    ref: "refs/heads/app-foundation"
  });
  assert.notEqual(result.status, 0);
  assert.deepEqual(result.args, []);
});

test("builds an allowlisted Pages artifact without publishing repository-only files", () => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-pages-test-"));
  const outputDirectory = path.join(temporaryRoot, "site");
  const repositoryRoot = path.join(__dirname, "..");
  try {
    const result = spawnSync(process.execPath, [pagesBuilder, outputDirectory], {
      cwd: repositoryRoot,
      encoding: "utf8"
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);

    const actualFiles = [];
    const collectFiles = (directory, prefix = "") => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const relativePath = path.posix.join(prefix, entry.name);
        if (entry.isDirectory()) collectFiles(path.join(directory, entry.name), relativePath);
        else actualFiles.push(relativePath);
      }
    };
    collectFiles(outputDirectory);

    const repositoryManifest = JSON.parse(fs.readFileSync(path.join(repositoryRoot, "agent-repo.json"), "utf8"));
    const expectedFiles = [...repositoryManifest.pages.assets].sort();
    assert.deepEqual(actualFiles.sort(), expectedFiles);

    for (const relativePath of expectedFiles) {
      assert.deepEqual(
        fs.readFileSync(path.join(outputDirectory, relativePath)),
        fs.readFileSync(path.join(repositoryRoot, relativePath)),
        "Published asset differs from source: " + relativePath
      );
    }

    assert.equal(fs.existsSync(path.join(outputDirectory, "existing-google-sheets-wallet-money-tracker-formula.txt")), false);
    assert.equal(fs.existsSync(path.join(outputDirectory, "tests")), false);
    assert.equal(fs.existsSync(path.join(outputDirectory, "src")), false);
    assert.equal(fs.existsSync(path.join(outputDirectory, "AGENTS.md")), false);

    const manifest = JSON.parse(fs.readFileSync(path.join(outputDirectory, "manifest.json"), "utf8"));
    assert.equal(manifest.start_url, "./");
    assert.equal(manifest.scope, "./");
    assert.equal(manifest.id, "./");
    assert.ok(fs.readFileSync(path.join(outputDirectory, "index.html"), "utf8").includes('href="./css/app.css"'));
    assert.match(fs.readFileSync(path.join(outputDirectory, "service-worker.js"), "utf8"), /"\.\/index\.html"/);
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test("regression workflow retrieves and byte-verifies optional service-worker TypeScript output", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  assert.match(workflow, /'tsconfig\.storage\.json'/);
  assert.match(workflow, /'src\/storage\.ts'/);
  assert.match(workflow, /cp js\/storage\.js \/tmp\/storage\.js\.committed/);
  assert.match(workflow, /cmp --silent \/tmp\/storage\.js\.committed js\/storage\.js/);
  assert.match(workflow, /'tsconfig\.service-worker\.json'/);
  assert.match(workflow, /'src\/service-worker\.ts'/);
  assert.match(workflow, /cp service-worker\.js \/tmp\/service-worker\.js\.committed/);
  assert.match(workflow, /cmp --silent \/tmp\/service-worker\.js\.committed service-worker\.js/);
});

test("CI and Pages workflows retrieve file lists from the repository manifest", () => {
  const regression = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  const deployment = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "deploy-pages.yml"), "utf8");
  assert.match(regression, /manifest\.ci\.requiredFiles/);
  assert.match(regression, /manifest\.ci\.optionalFiles/);
  assert.match(deployment, /manifest\.pages\.buildInputs/);
  assert.match(deployment, /manifest\.pages\.assets/);
});

test("regression workflow retrieves and byte-verifies the TypeScript view runtime", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  assert.match(workflow, /'tsconfig\.view\.json'/);
  assert.match(workflow, /'src\/view\.ts'/);
  assert.match(workflow, /'js\/view\.js'/);
  assert.match(workflow, /cp js\/view\.js \/tmp\/view\.js\.committed/);
  assert.match(workflow, /cmp --silent \/tmp\/view\.js\.committed js\/view\.js/);
});

test("Pages asset allowlist includes all generated TypeScript browser outputs", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const artifact of manifest.generatedArtifacts) {
    assert.ok(manifest.pages.assets.includes(artifact.output), artifact.output);
  }
});

test("regression workflow retrieves and byte-verifies the TypeScript movement-form runtime", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  assert.match(workflow, /'tsconfig\.movement-form\.json'/);
  assert.match(workflow, /'src\/movement-form\.ts'/);
  assert.match(workflow, /'js\/movement-form\.js'/);
  assert.match(workflow, /cp js\/movement-form\.js \/tmp\/movement-form\.js\.committed/);
  assert.match(workflow, /cmp --silent \/tmp\/movement-form\.js\.committed js\/movement-form\.js/);
});

test("Pages allowlist includes the TypeScript movement-form runtime", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  assert.ok(manifest.pages.assets.includes("js/movement-form.js"));
});

test("Pages allowlist excludes repository-only and private reference files", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const forbidden of ["AGENTS.md", "CORE_RULES.md", "agent-repo.json", "README.md", "existing-google-sheets-wallet-money-tracker-formula.txt"]) {
    assert.equal(manifest.pages.assets.includes(forbidden), false, forbidden);
  }
  assert.equal(manifest.pages.assets.some(file => file.startsWith("src/") || file.startsWith("tests/") || file.startsWith(".github/")), false);
});
