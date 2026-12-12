const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const installer = path.join(__dirname, "..", "..", "scripts", "ci-install-dependencies.sh");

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
