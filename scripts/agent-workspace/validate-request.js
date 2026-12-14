const fs = require('node:fs');

const taskIds = new Set(['verify-local', 'browser-e2e', 'ui-quality']);
const taskId = process.env.TASK_ID || '';
const sourceSha = process.env.SOURCE_SHA || '';
const errors = [];

if (!taskIds.has(taskId)) errors.push('Unknown task_id; choose an allowlisted task.');
if (!/^[a-f0-9]{64}$/.test(sourceSha)) errors.push('source_sha must be a full 64-character lowercase SHA-256 commit ID.');
if (errors.length) {
  process.stderr.write(errors.join('\n') + '\n');
  process.exit(2);
}
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `task_id=${taskId}\nsource_sha=${sourceSha}\n`);
}
