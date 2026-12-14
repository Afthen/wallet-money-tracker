# Agent-directed GitHub Actions workspace

The workspace is an API-addressable, disposable development computer. A versioned request causes a fresh hosted runner to check out an exact source commit (40-character SHA-1 or 64-character SHA-256), apply a bounded source-file patch, run repository-defined commands, and return a patch plus bounded logs and approved evidence. The agent retrieves the artifact, inspects it, and submits the accepted patch through the normal branch/PR path.

## API dispatch without a workflow-dispatch endpoint

The connected GitHub interface can create issues even when it does not expose the Actions workflow_dispatch endpoint. A dispatch issue is therefore the API transport:

1. Create an issue titled **[AGENT WORKSPACE] short task description**.
2. For an agent-authored issue, begin the body with the required provenance marker `<!-- authored-by:assistant -->`, then place the exact dispatch marker `<!-- agent-workspace:dispatch:v1 -->` on the next line. A manually authored owner request may begin directly with the dispatch marker.
3. Add one fenced JSON request block immediately after the dispatch marker.
4. Opening the issue triggers the workflow on the default branch. Only issues opened through the repository owner account with the marker and title prefix are accepted. This account check is not proof of human authorship when connected clients share the owner's GitHub identity; issue dispatch is a compute trigger, not an approval signal. Manual workflow dispatch is also restricted to the repository owner account.
5. Retrieve the run and artifact through GitHub Actions APIs. The issue remains the durable request record.

Manual workflow_dispatch remains available in the GitHub UI and accepts either the same complete JSON request or the simple SHA/task/profile fields.

## Runner and action versions

The workflow runs on GitHub-hosted Ubuntu 24.04 and uses Node.js 22 for repository tasks. Its action control plane uses `actions/checkout@v7.0.1` (including the SHA-256 repository initialization fix), `actions/setup-node@v7.2.0`, `actions/cache@v6.1.0`, and `actions/upload-artifact@v7.0.0`. These releases use the Node 24 action runtime and require Actions Runner 2.327.1 or newer; the hosted runner version is checked by GitHub's runner image.

## Request contract

The request schema is in schemas/agent-workspace/request.v1.schema.json. Example:

    {
      "schemaVersion": 1,
      "requestId": "issue-123",
      "taskId": "full-verification",
      "executionProfile": "github-hosted-ephemeral",
      "commitSha": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      "files": [
        {
          "operation": "write",
          "path": "src/example.ts",
          "content": "export const example = 1;\n"
        }
      ]
    }

The task ID selects a committed task definition; it never supplies a command, shell fragment, executable path, or environment variable. Dispatch issue bodies are capped at 64 KiB. Optional file operations support bounded UTF-8 writes and deletions: at most 20 files, 48 KiB per file, and 192 KiB total. Paths are relative and allowlisted. Traversal, symlinks, generated runtime outputs, .github, governance contracts, and secrets paths are rejected. Generated outputs may enter the returned patch only when the selected trusted task profile explicitly declares them. Binary files are not accepted.

Supported tasks:
- repository-checks: Node regression and repository-contract validation.
- browser-e2e: Chromium browser end-to-end tests.
- full-verification: generated TypeScript build, strict typecheck, regression, repository validation, and Chromium E2E.
- ui-quality: markup, accessibility, responsive geometry, visual regression, and Lighthouse checks. Approved screenshots and reports are copied into the artifact.

## Result and patch contract

Task definitions explicitly declare generated output paths. The returned patch contains only the request's source paths plus the selected task's declared generated outputs; it does not sweep arbitrary workspace changes.

The result schema is in schemas/agent-workspace/result.v1.schema.json. It records requested and actual source SHAs, controller SHA, runner and Node versions, command identifiers and argument vectors, exit codes, durations, timeouts, bounded log sizes, changed paths, artifact inventory, and limitations.

The artifact contains:
- request.json: sanitized request summary and file hashes, not raw source contents.
- result.json: machine-readable outcome, including setup and validation failures.
- workspace.patch: Git patch for requested paths plus only the generated outputs explicitly declared by the selected task profile; capped at 2 MiB.
- command-NN.log: one log per command, capped at 5 MiB; each registered command has a maximum 30-minute timeout.
- evidence/**: only task-declared evidence directories, capped at 100 files and 40 MiB.

The hosted job has a six-hour hard timeout. Each command is independently timed and killed on timeout; task logs are capped at 5 MiB each, returned patches at 2 MiB, and evidence at 100 files / 40 MiB. npm downloads and Playwright browsers are cached by lockfile identity to reduce repeated runner setup. Every request receives its own concurrency key so a burst of dispatches does not replace an earlier pending request. Before Playwright installs its required system libraries, the workflow temporarily disables only the unreachable Microsoft apt source; Ubuntu's package feeds remain enabled. The workflow uploads the result artifact even when validation, checkout, dependency installation, browser setup, or task execution fails, provided the hosted runner remains available. Artifacts expire after 14 days.

## Security boundary

- Workflow permissions are contents: read and issues: read; no repository write token, secrets, deployment credential, OIDC identity, PR mutation, or cross-repository access is provided.
- Checkout credentials are not persisted.
- Task subprocesses receive an explicit environment allowlist; GitHub tokens and Actions runtime credentials are not forwarded.
- Only committed task definitions are executable. The runner uses npm run with fixed registered scripts, argument arrays, and shell disabled.
- The runner applies changes only after rejecting unsafe paths and symlink traversal. Governance/workflow files cannot be changed through this request interface.
- Submitted source code is executed by the selected task. Treat patches as executable, potentially untrusted code; the hosted runner is disposable, but it is not a hostile-code isolation boundary. No secrets or write credentials are supplied, and owner intent must be established outside the issue marker.
- Locked dependency installation uses npm ci --ignore-scripts. In workspace task mode, the separate UI-tool installer also uses --ignore-scripts; the ordinary UI-quality workflow retains its existing installation semantics.
- Execution is bounded by a six-hour hosted-job limit, per-command timeouts, 5-MiB logs, and bounded patch/evidence artifacts.
- Wallet records, browser profiles, financial exports, credentials, and real user data must never enter requests, logs, fixtures, screenshots, or artifacts. Use synthetic data only.

## Lifecycle and future backends

Every run is an isolated Ubuntu 24.04 hosted runner. Its filesystem is destroyed after the run; only declared artifacts persist. A continuation starts from an explicit commit SHA and may consume a returned patch as a new request. This is not a live terminal, persistent VM, or autonomous model running inside Actions.

The protocol is backend-neutral: immutable source SHA + versioned request + task profile in; versioned result + patch + evidence out. A future persistent VM or another execution backend can implement the same contract without changing request/result semantics. GitHub Actions is the first disposable backend, not the architectural ceiling.
