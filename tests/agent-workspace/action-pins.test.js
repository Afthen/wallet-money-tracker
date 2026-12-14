"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function collectWorkflowSources(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\\.ya?ml$/i.test(entry.name))
    .sort((left, right) => left.name.localeCompare(right.name))
    .map(entry => ({
      file: entry.name,
      content: fs.readFileSync(path.join(directory, entry.name), "utf8")
    }));
}

function validateActionPins(workflows, entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error("The action lock must contain at least one entry.");
  const lock = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry.action !== "string" || typeof entry.repository !== "string" ||
        typeof entry.releaseTag !== "string" || !/^[0-9a-f]{40}$/.test(entry.sha) ||
        entry.pinnedRef !== entry.action + "@" + entry.sha ||
        !(entry.action === entry.repository || entry.action.startsWith(entry.repository + "/"))) {
      throw new Error("Malformed action lock entry: " + JSON.stringify(entry));
    }
    if (lock.has(entry.pinnedRef)) throw new Error("Duplicate action lock entry: " + entry.pinnedRef);
    lock.set(entry.pinnedRef, entry);
  }

  const observed = new Set();
  const pattern = /^\\s*uses:\\s*([^\\s#]+)/gm;
  for (const workflow of workflows) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(workflow.content))) {
      const reference = match[1];
      if (reference.startsWith("./")) continue;
      const separator = reference.lastIndexOf("@");
      if (separator < 1) throw new Error(workflow.file + ": action reference is not pinned: " + reference);
      const action = reference.slice(0, separator);
      const sha = reference.slice(separator + 1);
      if (!/^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+(?:\\/[A-Za-z0-9_.-]+)*$/.test(action) ||
          !/^[0-9a-f]{40}$/.test(sha)) {
        throw new Error(workflow.file + ": action reference must use a full lowercase 40-character commit SHA: " + reference);
      }
      if (!lock.has(reference)) throw new Error(workflow.file + ": action reference is missing from the lock or has drifted: " + reference);
      observed.add(reference);
    }
  }

  for (const reference of lock.keys()) {
    if (!observed.has(reference)) throw new Error("Unused action lock entry: " + reference);
  }
  return { workflowCount: workflows.length, actionReferenceCount: observed.size };
}

test("every repository workflow uses only locked immutable action commit references", () => {
  const root = path.resolve(__dirname, "../..");
  const lock = JSON.parse(fs.readFileSync(path.join(root, "config/github-actions-lock.json"), "utf8"));
  assert.equal(lock.schemaVersion, 1);
  const result = validateActionPins(
    collectWorkflowSources(path.join(root, ".github/workflows")),
    lock.actions
  );
  assert.equal(result.workflowCount > 0, true);
  assert.equal(result.actionReferenceCount, lock.actions.length);
});

test("rejects mutable version tags and abbreviated commit references", () => {
  for (const reference of ["actions/checkout@v4", "actions/checkout@abc123", "actions/checkout@" + "a".repeat(40).toUpperCase()]) {
    assert.throws(() => validateActionPins([{file:"fixture.yml",content:"steps:\\n  - uses: " + reference + "\\n"}], [
      {action:"actions/checkout",repository:"actions/checkout",releaseTag:"v4",sha:"a".repeat(40),pinnedRef:"actions/checkout@"+"a".repeat(40)}
    ]));
  }
});

test("rejects unknown pinned actions and lock drift", () => {
  const lock = [{action:"actions/checkout",repository:"actions/checkout",releaseTag:"v4",sha:"a".repeat(40),pinnedRef:"actions/checkout@"+"a".repeat(40)}];
  assert.throws(() => validateActionPins([{file:"fixture.yml",content:"uses: actions/setup-node@"+"b".repeat(40)}],lock),/missing from the lock/);
  assert.throws(() => validateActionPins([{file:"fixture.yml",content:"uses: actions/checkout@"+"b".repeat(40)}],lock),/missing from the lock/);
});

test("rejects duplicate, malformed, and unused lock entries", () => {
  const entry = {action:"actions/checkout",repository:"actions/checkout",releaseTag:"v4",sha:"a".repeat(40),pinnedRef:"actions/checkout@"+"a".repeat(40)};
  assert.throws(() => validateActionPins([{file:"fixture.yml",content:"uses: " + entry.pinnedRef}], [entry,entry]),/Duplicate/);
  assert.throws(() => validateActionPins([{file:"fixture.yml",content:"uses: " + entry.pinnedRef}], [{...entry,sha:"short"}]),/Malformed/);
  assert.throws(() => validateActionPins([{file:"fixture.yml",content:"uses: " + entry.pinnedRef}], [entry,{...entry,action:"actions/setup-node",repository:"actions/setup-node",sha:"b".repeat(40),pinnedRef:"actions/setup-node@"+"b".repeat(40)}]),/Unused/);
});

module.exports = { collectWorkflowSources, validateActionPins };
