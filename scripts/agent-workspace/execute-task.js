const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const tasks = Object.freeze({
  'verify-local': { command: 'npm', args: ['run', 'verify:local'], timeoutMs: 12 * 60 * 1000 },
  'browser-e2e': { command: 'npm', args: ['run', 'test:e2e'], timeoutMs: 15 * 60 * 1000 },
  'ui-quality': { command: 'npm', args: ['run', 'ui-quality'], timeoutMs: 25 * 60 * 1000 }
});

const taskId = process.env.TASK_ID || '';
const requestedSha = process.env.REQUESTED_SHA || '';
const outputDir = path.resolve('artifacts/agent-workspace');
fs.mkdirSync(outputDir, { recursive: true });

function gitHead() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Unable to read checked-out commit.');
  return result.stdout.trim();
}

const actualSha = gitHead();
const task = tasks[taskId];
const startedAt = new Date().toISOString();
let status = 'failed';
let exitCode = 1;
let stdout = '';
let stderr = '';
let durationMs = 0;
let failure = null;

try {
  if (!task) throw new Error('Task is not in the allowlist.');
  if (!/^[a-f0-9]{64}$/.test(requestedSha)) throw new Error('Requested SHA is malformed.');
  if (actualSha !== requestedSha) throw new Error('Checked-out HEAD does not match requested SHA.');
  const started = Date.now();
  const result = spawnSync(task.command, task.args, {
    encoding: 'utf8',
    timeout: task.timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: 'true', GITHUB_ACTIONS: 'true' }
  });
  durationMs = Date.now() - started;
  stdout = (result.stdout || '').slice(-200000);
  stderr = (result.stderr || '').slice(-200000);
  exitCode = Number.isInteger(result.status) ? result.status : 1;
  if (result.error) failure = result.error.code === 'ETIMEDOUT' ? 'Task timed out.' : 'Task process could not be started.';
  status = exitCode === 0 && !failure ? 'success' : 'failed';
} catch (error) {
  failure = error.message;
}

const finishedAt = new Date().toISOString();
fs.writeFileSync(path.join(outputDir, 'stdout.log'), stdout);
fs.writeFileSync(path.join(outputDir, 'stderr.log'), stderr);
const manifest = {
  schemaVersion: 1,
  taskId,
  requestedSha,
  actualSha,
  status,
  exitCode,
  startedAt,
  finishedAt,
  durationMs,
  failure,
  runner: { os: process.platform, node: process.version },
  commandId: taskId,
  limitations: ['Ephemeral GitHub-hosted runner; no persistent shell.', 'No repository write credentials are available to the task process.', 'This run verifies a fixed allowlisted task; it does not accept arbitrary shell commands or return workspace edits.']
};
fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify(manifest, null, 2) + '\n');
if (status !== 'success') process.exitCode = 1;
