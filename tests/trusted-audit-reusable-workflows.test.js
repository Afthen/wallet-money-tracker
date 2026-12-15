const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

test('trusted reusable audit cores are workflow_call-only and use read-only permissions', () => {
  const cases = [
    {
      caller: '.github/workflows/agent-task-graph.yml',
      template: '.github/audit-caller-templates/agent-task-graph.yml',
      core: '.github/workflows/agent-task-graph-core.yml',
      expectedUses: 'uses: Afthen/wallet-money-tracker/.github/workflows/agent-task-graph-core.yml@main'
    },
    {
      caller: '.github/workflows/branch-lifecycle-audit.yml',
      template: '.github/audit-caller-templates/branch-lifecycle-audit.yml',
      core: '.github/workflows/branch-lifecycle-core.yml',
      expectedUses: 'uses: Afthen/wallet-money-tracker/.github/workflows/branch-lifecycle-core.yml@main'
    }
  ];
  const manifest = JSON.parse(read('agent-audit-caller-manifest.json'));
  assert.equal(manifest.schemaVersion, 1);

  for (const item of cases) {
    const template = read(item.template);
    const core = read(item.core);
    const entry = manifest.callers[item.caller];

    assert.ok(entry, item.caller + ' must have a manifest entry');
    assert.equal(entry.template, item.template);
    assert.equal(entry.sha256, digest(template));
    assert.ok(template.includes(item.expectedUses));
    assert.ok(template.includes('caller_event_name: ${{ github.event_name }}'));
    assert.ok(template.includes('pull_request:'));
    assert.equal(template.includes('steps:'), false);
    assert.equal(template.includes('workflow_run:'), false);
    assert.ok(template.includes("github.event_name == 'pull_request' && 'pr-direct' || 'repo'"), "direct PR callers must not share the legacy workflow-run concurrency key");
    assert.equal(template.includes('pull_request_target:'), false);
    assert.ok(template.includes('contents: read'));
    assert.ok(template.includes('issues: read'));
    assert.ok(template.includes('pull-requests: read'));
    assert.ok(template.includes('actions: read'));
    assert.equal(template.includes('contents: write'), false);

    assert.ok(core.includes('on:\n  workflow_call:\n    inputs:\n      caller_event_name:'));
    assert.equal(core.includes('pull_request_target:'), false);
    assert.equal(core.includes('workflow_run:'), false);
    assert.ok(core.includes('Verify trusted caller workflow definition'));
    assert.ok(core.includes('github.rest.repos.getContent'));
    assert.ok(core.includes("crypto.createHash('sha256')"));
    assert.ok(core.includes('PR caller workflow differs from the trusted reusable-workflow template.'));
    assert.ok(core.includes('sourceSha: validatorSha'));
    assert.ok(core.includes('subjectSha: context.payload.pull_request?.head?.sha || context.sha'));
    assert.ok(core.includes('github.ref_name == github.event.repository.default_branch && github.sha || github.event.repository.default_branch'));
    assert.ok(core.includes('contents: read'));
    assert.equal(core.includes('contents: write'), false);
  }
});

test('canonical branch lifecycle caller is restricted to main pushes and bounded reconciliation', () => {
  const template = read('.github/audit-caller-templates/branch-lifecycle-audit.yml');
  assert.ok(template.includes('push:\n    branches: [main]'));
  assert.ok(template.includes("cron: '17 */6 * * *'"));
  assert.equal(template.includes("branches: ['**']"), false);
});

test('canonical callers invoke only trusted reusable workflow cores', () => {
  for (const pathName of [
    '.github/audit-caller-templates/agent-task-graph.yml',
    '.github/audit-caller-templates/branch-lifecycle-audit.yml'
  ]) {
    const content = read(pathName);
    assert.ok(content.includes('jobs:\n  audit:\n    uses: Afthen/wallet-money-tracker/.github/workflows/'));
    assert.equal(content.includes('run:'), false);
    assert.equal(content.includes('steps:'), false);
  }
});
