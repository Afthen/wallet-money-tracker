const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const validator = path.join(__dirname, '../../scripts/agent-workspace/validate-request.js');
const sha = 'a'.repeat(64);

function validate(taskId, sourceSha) {
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-workspace-test-'));
  const result = spawnSync(process.execPath, [validator], {
    encoding: 'utf8',
    env: { ...process.env, TASK_ID: taskId, SOURCE_SHA: sourceSha, GITHUB_OUTPUT: '', AGENT_WORKSPACE_OUTPUT_DIR: outputDir }
  });
  return { result, outputDir };
}

test('accepts an allowlisted task and full immutable SHA', t => {
  const { result, outputDir } = validate('verify-local', sha);
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, 'result.json'), 'utf8'));
  assert.equal(manifest.status, 'not_started');
  assert.equal(manifest.requestedSha, sha);
});

test('rejects unknown task identifiers', t => {
  const { result, outputDir } = validate('npm-test; rm -rf .', sha);
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown task_id/);
});

test('rejects shortened and non-hexadecimal commit identifiers', t => {
  const short = validate('verify-local', 'deadbeef');
  const invalid = validate('verify-local', 'g'.repeat(64));
  t.after(() => {
    fs.rmSync(short.outputDir, { recursive: true, force: true });
    fs.rmSync(invalid.outputDir, { recursive: true, force: true });
  });
  assert.equal(short.result.status, 2);
  assert.equal(invalid.result.status, 2);
  const manifest = JSON.parse(fs.readFileSync(path.join(short.outputDir, 'result.json'), 'utf8'));
  assert.equal(manifest.status, 'rejected');
  assert.match(manifest.failure, /64-character/);
});

test('rejects shell-like task IDs rather than executing them', t => {
  const { result, outputDir } = validate('verify-local && echo injected', sha);
  t.after(() => fs.rmSync(outputDir, { recursive: true, force: true }));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown task_id/);
});
