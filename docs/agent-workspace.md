# Level 1 GitHub Actions development workspace

The **Agent development workspace** workflow is a manually dispatched, ephemeral task runner layered over the existing CI workflows. It is not a persistent shell, does not attach this ChatGPT session to a runner, and does not replace Regression tests, UI quality, task-graph, or branch-lifecycle gates.

## Dispatch

1. Open **Actions → Agent development workspace → Run workflow**.
2. Enter the exact 40- or 64-character commit SHA to inspect.
3. Select the `github-hosted-ephemeral` execution profile (the initial runner backend).
4. Select one repository-defined task:
   - `repository-checks`: Node regression and repository-contract validation.
   - `browser-e2e`: Chromium browser E2E.
   - `full-verification`: generated TypeScript build, strict typecheck, Node regression, repository validation, and Chromium E2E.
5. Start the workflow. The workflow checks out the requested SHA into an isolated `workspace/` directory and independently confirms that `HEAD` equals the requested SHA before running any task.
6. Download the `agent-workspace-<run>-<attempt>` artifact from the completed run. It contains `result.json` and one bounded log per executed command.

The workflow accepts no command strings, arbitrary paths, scripts, or environment overrides. Task IDs map to committed definitions in `scripts/agent-workspace/tasks.json`; the executor accepts only `npm run <script>` entries from those definitions. Add a new task by changing that reviewed file and its tests—not by widening dispatch inputs.

## Result contract

`schemas/agent-workspace/result.v1.schema.json` defines the versioned result. It records the requested and checked-out commit SHAs, task ID, ephemeral profile, start/end timestamps, exact argument vectors, exit codes, log names, and bounded log sizes. Logs are capped at 5 MiB per command; overflow terminates the command and fails the task. A failed task still uploads its result/log artifact before the workflow is marked failed.

Artifacts expire after seven days. They are evidence for that run, not durable workspace state or a resumable filesystem.

## Security boundary

- `contents: read` is the only workflow permission.
- Checkout does not persist its token credentials.
- No repository secrets, write token, PR mutation, branch push, deployment, or cross-repository access is configured.
- Only committed, allowlisted tasks run; subprocesses use argument arrays with `shell: false`.
- The tasks are repository checks using synthetic fixtures. Do not add tasks that read real wallet records, user browser profiles, or private financial exports; do not upload those records.
- The artifact contains task logs and the machine-readable result only. Extend artifact collection only with explicit path allowlists and privacy review.

## Runner boundary and limitations

The task contract is independent of the hosted runner implementation: exact commit + task ID in; versioned result + bounded evidence out. GitHub-hosted Ubuntu runners are destroyed after each run. The interface therefore enables repeatable remote execution and artifact retrieval, but not interactive terminal access, persistent files between runs, automatic patch application, or guaranteed continuation. A future persistent VM/workspace backend can implement the same task/result contract without changing task definitions.

A successful CI run validates the workflow and executor code. Actual end-use is not proven until a manual dispatch is run, the exact requested SHA is confirmed in `result.json`, and the artifact is downloaded and inspected.
