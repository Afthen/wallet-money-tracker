const fs = require('node:fs');
const path = require('node:path');

const taskIds = new Set(['verify-local', 'browser-e2e', 'ui-quality']);
const taskId = process.env.TASK_ID || '';
const sourceSha = process.env.SOURCE_SHA || '';
const errors = [];

const outputDir = path.resolve(process.env.AGENT_WORKSPACE_OUTPUT_DIR || 'artifacts/agent-workspace');
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(path.join(outputDir, 'stdout.log'), '');
fs.writeFileSync(path.join(outputDir, 'stderr.log'), '');

if (!taskIds.has(taskId)) errors.push('Unknown task_id; choose an allowlisted task.');
if (!/^[a-f0-9]{64}$/.test(sourceSha)) errors.push('source_sha must be a full 64-character lowercase SHA-256 commit ID.');

const initialResult = {
  schemaVersion: 1,
  taskId,
  requestedSha: sourceSha,
  actualSha: null,
  status: errors.length ? 'rejected' : 'not_started',
  exitCode: errors.length ? 2 : null,
  startedAt: new Date().toISOString(),
  finishedAt: null,
  durationMs: 0,
  failure: errors.length ? errors.join(' ') : 'Task has not started; inspect the workflow run for setup failures.',
  runner: { os: process.platform, node: process.version },
  commandId: taskIds.has(taskId) ? taskId : null,
  limitations: ['Ephemeral GitHub-hosted runner; no persistent shell.', 'No repository write credentials are available to the task process.']
};
fs.writeFileSync(path.join(outputDir, 'result.json'), JSON.stringify(initialResult, null, 2) + '\n');

if (errors.length) {
  process.stderr.write(errors.join('\n') + '\n');
  process.exit(2);
}
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `task_id=${taskId}\nsource_sha=${sourceSha}\n`);
}
