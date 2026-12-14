# Agent development workspace (Level 1)

This workflow runs a **fixed, allowlisted verification task** on a disposable GitHub-hosted runner. It is the first execution-interface slice, not a persistent development shell.

## Dispatch

Open **Actions → Agent development workspace → Run workflow**. Select one task and provide the full 64-character commit SHA to test:

- `verify-local`: generated TypeScript output, strict typechecks, Node regression suite, and repository-contract validation.
- `browser-e2e`: Chromium browser E2E.
- `ui-quality`: deterministic markup, accessibility, responsive geometry, visual, prototype, and Lighthouse checks.

Unknown tasks and malformed SHAs are rejected before checkout. The runner checks out the exact requested commit and the executor independently compares `git rev-parse HEAD` with that SHA.

## Results and continuation

Each run uploads an artifact named `agent-workspace-<run-id>-<task-id>` containing `result.json`, `stdout.log`, and `stderr.log`. The manifest records the requested and actual SHA, task ID, status, exit code, timestamps, duration, and runner/Node versions. Artifacts are retained for 14 days. Retrieve the run, jobs, and artifact through the GitHub Actions interfaces; use the exact recorded SHA as the reconstruction point for a later run.

## Security and limitations

- Only three predefined task IDs are accepted. No arbitrary command or shell text is accepted.
- The workflow has `contents: read`; checkout credentials are not persisted, and the task process receives no GitHub token.
- Logs are bounded. Do not add tasks that emit personal wallet data, secrets, environment dumps, or private records.
- The runner is destroyed after each run. Artifacts are outputs, not a resumable filesystem.
- This first slice runs fixed verification tasks; it does not yet accept source patches, commit changes, or return a modified working tree.
- A workflow dispatch and artifact retrieval API must be available to the calling agent for a complete automated round trip. The currently connected GitHub toolset exposes run/artifact retrieval but no workflow-dispatch operation, so live agent-side round-trip acceptance remains pending.
