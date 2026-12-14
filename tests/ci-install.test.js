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

test("CI manifest declares the service-worker TypeScript inputs and output", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const file of ["tsconfig.service-worker.json", "src/service-worker.ts", "service-worker.js"]) {
    assert.ok(manifest.ci.optionalFiles.includes(file), file);
  }
});

test("CI and Pages workflows use exact checkout and preserve the Pages manifest allowlist", () => {
  const regression = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "test.yml"), "utf8");
  const deployment = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "deploy-pages.yml"), "utf8");
  assert.ok(regression.includes("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"));
  assert.ok(regression.includes('git checkout --detach "$GITHUB_SHA"'));
  assert.doesNotMatch(regression, /repos\.getContent/);
  assert.ok(deployment.includes("actions/checkout@11d5960a326750d5838078e36cf38b85af677262"));
  assert.ok(deployment.includes('git checkout --detach "$GITHUB_SHA"'));
  assert.doesNotMatch(deployment, /repos\.getContent/);
  assert.doesNotMatch(deployment, /actions\/configure-pages@v5/);
  assert.ok(deployment.includes("actions/upload-pages-artifact@56afc609e74202658d3ffba0e8f6dda462b719fa"));
  assert.ok(deployment.includes("actions/deploy-pages@d6db90164ac5ed86f2b6aed7e0febac5b3c0c03e"));
  const build = fs.readFileSync(path.join(__dirname, "..", "scripts", "build-pages-site.js"), "utf8");
  assert.match(build, /manifest\.pages/);
  assert.match(build, /manifest\.pages/);
  assert.match(build, /manifest\.pages && manifest\.pages\.assets/);
});

test("CI manifest declares the TypeScript view inputs and output", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const file of ["tsconfig.view.json", "src/view.ts", "js/view.js"]) {
    assert.ok(manifest.ci.optionalFiles.includes(file), file);
  }
});

test("Pages asset allowlist includes all generated TypeScript browser outputs", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const artifact of manifest.generatedArtifacts) {
    assert.ok(manifest.pages.assets.includes(artifact.output), artifact.output);
  }
});

test("CI manifest declares the TypeScript movement-form inputs and output", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "agent-repo.json"), "utf8"));
  for (const file of ["tsconfig.movement-form.json", "src/movement-form.ts", "js/movement-form.js"]) {
    assert.ok(manifest.ci.optionalFiles.includes(file), file);
  }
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
