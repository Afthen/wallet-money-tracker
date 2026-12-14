const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const validator = path.join(__dirname, '../../scripts/agent-workspace/validate-request.js');
const sha = 'a'.repeat(64);

function validate(taskId, sourceSha) {
  return spawnSync(process.execPath, [validator], {
    encoding: 'utf8',
    env: { ...process.env, TASK_ID: taskId, SOURCE_SHA: sourceSha, GITHUB_OUTPUT: '' }
  });
}

test('accepts an allowlisted task and full immutable SHA', () => {
  const result = validate('verify-local', sha);
  assert.equal(result.status, 0, result.stderr);
});

test('rejects unknown task identifiers', () => {
  const result = validate('npm-test; rm -rf .', sha);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown task_id/);
});

test('rejects shortened and non-hexadecimal commit identifiers', () => {
  assert.equal(validate('verify-local', 'deadbeef').status, 2);
  assert.equal(validate('verify-local', 'g'.repeat(64)).status, 2);
});

test('rejects shell-like task IDs rather than executing them', () => {
  const result = validate('verify-local && echo injected', sha);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown task_id/);
});
