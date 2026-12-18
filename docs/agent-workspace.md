# Level 1 GitHub Actions workspace

The workspace is an API-addressable, disposable development computer. A versioned request causes a fresh hosted runner to check out an exact source commit (40-character SHA-1 or 64-character SHA-256), apply a bounded source-file patch, run repository-defined commands, and return a patch plus bounded logs and approved evidence. The orchestration layer retrieves the artifact, inspects it, and submits the accepted patch through the normal branch/PR path.

## API dispatch without a workflow-dispatch endpoint

The connected GitHub interface can create issues even when it does not expose the Actions workflow_dispatch endpoint. A dispatch issue is therefore the API transport:

1. Create an issue titled **[AGENT WORKSPACE] short task description**.
2. For an assistant-authored issue, begin the body with the required provenance marker `<!-- authored-by:assistant -->`, then place the exact dispatch marker `<!-- agent-workspace:dispatch:v1 -->` on the next line. A manually authored owner request may begin directly with the dispatch marker.
3. Add one fenced JSON request block immediately after the dispatch marker.
4. Opening the issue triggers the workflow on the default branch. Only issues opened through the repository owner account with the marker and title prefix are accepted. This account check is not proof of human authorship when connected clients share the owner's GitHub identity; issue dispatch is a compute trigger, not an approval signal. Manual workflow dispatch is also restricted to the repository owner account.
5. Retrieve the run and artifact through GitHub Actions APIs. The issue remains the durable request record.

### Correcting and retrying a dispatch

- If request validation or execution fails, edit the existing dispatch issue's **body**. Keep the owner-authored dispatch marker and replace/correct the fenced JSON request. A body edit triggers a workflow evaluation, but the task runs only when the fenced request payload differs from the previous issue body; metadata-only body edits are successful no-ops.
- Do not create a replacement issue for a corrected request. The issue remains the durable work item, while each actual execution has its own run ID and artifact.
- Issue dispatches are serialized by issue ID. On an `issues.edited` event, the workflow extracts the raw fenced JSON request from both `github.event.changes.body.from` and the current body. It skips request validation, task execution, checkpoint creation, and artifact upload when those payloads are identical. The initial `issues.opened` event runs normally.
- Malformed JSON can still be fingerprinted because the raw fenced payload is extracted before JSON parsing. Correcting the JSON changes the payload and triggers a new attempt. To intentionally rerun an unchanged request after a transient failure, change `retryReason` to a new bounded explanation; the controller derives a new request identity from the changed payload.
- The workflow retains read-only token permissions; it does not attempt to write Actions caches, issue comments, refs, or other durable receipts. Therefore it guarantees per-issue serialization and suppresses metadata-only replays, but cannot guarantee exactly-once execution if GitHub independently redelivers the same request-changing webhook event. Strong cross-delivery deduplication requires a separately approved writable coordination store.
- Manual `workflow_dispatch` runs bypass issue-edit comparison and retain their unique run-scoped concurrency groups.

Manual workflow_dispatch remains available in the GitHub UI and accepts the same request JSON. For a task with a durable reservation, the controller resolves the current checkpoint from the reservation registry and checks it against the live task branch. For a standalone non-task request, select the source/checkout revision through the separate `commit_sha` workflow input; do not include source SHA, checkout SHA, or request ID in the JSON payload.

## Runner and action versions

The workflow runs on GitHub-hosted Ubuntu 24.04 and uses Node.js 22 for repository tasks. Its action control plane uses `actions/checkout@v7.0.1` (including the SHA-256 repository initialization fix), `actions/setup-node@v7.2.0`, `actions/cache@v6.1.0`, and `actions/upload-artifact@v7.0.0`. These releases use the Node 24 action runtime and require Actions Runner 2.327.1 or newer; the hosted runner version is checked by GitHub's runner image.

## Request contract

The request schema is in schemas/agent-workspace/request.v1.schema.json. The caller supplies the task, bounded iteration options, optional `retryReason`, and bounded file operations. Callers must not supply `requestId`, `sourceSha`, or `commitSha`: the controller derives a stable request identity from canonical payload content plus both SHA values. For issue tasks, `sourceSha` is the immutable task checkpoint base, while `commitSha` is the exact current task-branch checkpoint resolved from the durable reservation and verified against the live branch. For standalone `workflow_dispatch` requests, both values derive from the separate `commit_sha` input (or the default event SHA), never from request JSON. The normalized request and result artifacts contain the controller-generated request ID, immutable `sourceSha`, and current checkout `commitSha`. The controller generates executionId and eventId and binds the applicable `runId` from trusted GitHub runtime context. Source event times remain on GitHub issues, comments, reviews, workflow runs, and commits. Separate `startedAt`, `finishedAt`, command `durationMs`, and checkpoint `createdAt` are local runtime telemetry for measuring the bounded execution/checkpoint lifecycle; they are not duplicated event identity fields or commit timestamps. Example:

    {
      "schemaVersion": 1,
      "taskId": "full-verification",
      "executionProfile": "github-hosted-ephemeral",
      "execution": {
        "iteration": 1,
        "maxIterations": 5,
        "parentExecutionId": null,
        "parentCheckpointSha256": null,
        "timeBudgetSeconds": 1800,
        "outputBudgetBytes": 5242880,
        "fileBudget": 20
      },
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

## Artifact integrity manifest

Each run that reaches the trusted control-plane checkout writes SHA256SUMS.json after result finalization and before artifact upload. The separately versioned manifest inventories every regular file in the artifact output directory except itself. Each entry contains a normalized relative path, byte length, and lowercase SHA-256 digest. Paths are sorted lexicographically so identical output files produce byte-for-byte deterministic manifest content.

The runner-side manifest generator verifies its own output before upload. For a downloaded artifact, use the separate consumer verifier below; it is an independent implementation and does not import the generator.

### Independent downloaded-artifact verification

Obtain the artifact ID from the workflow run and retrieve the artifact's digest field from GitHub's artifact API. The digest is normally formatted as sha256:<64 lowercase hex characters>. With GitHub CLI:

    gh api repos/Afthen/wallet-money-tracker/actions/artifacts/ARTIFACT_ID --jq .digest
    gh api repos/Afthen/wallet-money-tracker/actions/artifacts/ARTIFACT_ID/zip > /tmp/agent-workspace.zip
    mkdir -p /tmp/agent-workspace-extracted
    unzip -q /tmp/agent-workspace.zip -d /tmp/agent-workspace-extracted
    node scripts/agent-workspace/verify-artifact.js /tmp/agent-workspace-extracted /tmp/agent-workspace.zip "sha256:EXPECTED_DIGEST"

The command streams the downloaded ZIP and each artifact file, compares the ZIP SHA-256 to GitHub's API digest, validates the strict manifest contract, rejects symlinks/special files/unsafe paths, checks the exact extracted file inventory, and independently recomputes every file's byte length and SHA-256. It emits a machine-readable JSON report and exits nonzero on any mismatch.

The manifest covers request.json, result.json, workspace.patch, command logs, and approved evidence when those files exist. It excludes itself and does not cover the outer ZIP archive; the consumer verifier checks that archive separately against the digest returned by GitHub. This establishes consistency with GitHub's artifact metadata and detects accidental or post-upload corruption. It is not a digital signature or proof against a compromised runner, GitHub account, or artifact service.

A manifest-generation failure fails the workflow, but the workflow still attempts to upload the available diagnostic files. If the trusted control-plane checkout itself fails, the manifest step is skipped and the fallback result artifact remains explicitly incomplete.

## Result and patch contract

Task definitions explicitly declare generated output paths. The returned patch contains only the request's source paths plus the selected task's declared generated outputs; it does not sweep arbitrary workspace changes.

The result schema is in schemas/agent-workspace/result.v1.schema.json. It records the exact requested and checked-out checkpoint SHAs, controller SHA, runner and Node versions, task/execution/event correlation, applicable workflow run ID, iteration ancestry and budgets, command identifiers and argument vectors, exit codes, durations, timeouts, bounded log sizes, changed paths, artifact inventory, and limitations. New requests and event metadata do not generate or transport a duplicate event timestamp. Legacy result artifacts may still contain `execution.occurredAt` for compatibility; preserve it when reading old artifacts, but never treat it as authoritative over the GitHub source-native event time.

The artifact contains:
- request.json: sanitized request summary and file hashes, not raw source contents.
- result.json: machine-readable outcome, including setup and validation failures and the normalized execution metadata.
- checkpoint.json: durable per-iteration recovery record, including the exact result digest and digests for every regular file in the output artifact (request summary, prepared state, patch, logs, and evidence); the separate manifest still covers checkpoint.json and result.json.
- workspace.patch: Git patch for requested paths plus only the generated outputs explicitly declared by the selected task profile; capped at 2 MiB.
- command-NN.log: one log per command, capped at 5 MiB; each registered command has a maximum 30-minute timeout.
- evidence/**: only task-declared evidence directories, capped at 100 files and 40 MiB.

The hosted job has a six-hour hard timeout. Each command is independently timed and killed on timeout; task logs are capped at 5 MiB each, returned patches at 2 MiB, and evidence at 100 files / 40 MiB. npm downloads and Playwright browsers are cached by lockfile identity to reduce repeated runner setup. Issue-based dispatches share a concurrency group keyed by the durable issue ID, so revisions of one work item cannot execute concurrently; unrelated issues remain independent. Manual runs retain unique run-scoped groups. Before Playwright installs its required system libraries, the workflow temporarily disables only the unreachable Microsoft apt source; Ubuntu's package feeds remain enabled. The workflow uploads the result artifact even when validation, checkout, dependency installation, browser setup, or task execution fails, provided the hosted runner remains available. Artifacts expire after 14 days.

## Security boundary

- The workspace execution job receives only contents: read and issues: read; it receives no repository write token, secrets, deployment credential, OIDC identity, PR mutation, or cross-repository access. The separate trusted writer is the sole exception and is disabled by default behind `AGENT_COMMIT_APPLY_ENABLED`.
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

The protocol is backend-neutral: immutable task source SHA + current checkpoint SHA + versioned request + task profile in; versioned result + patch + evidence out. A future persistent VM or another execution backend can implement the same contract without changing request/result semantics. GitHub Actions is the first disposable backend, not the architectural ceiling.


## Bounded iterations and durable recovery

A request is one bounded execution iteration, not an autonomous reasoning loop inside Actions. The orchestration layer remains responsible for inspecting the result, choosing the next action, and submitting another request when needed. Each request carries a one-based iteration number, a maximum iteration count (1–10), a causal parent execution/checkpoint reference for iterations after the first, and explicit time/output/file budgets. The controller binds the durable task ID and generates a fresh execution ID and event ID for every attempt and binds the GitHub Actions `runId` from trusted runtime context when applicable. Event time is not generated or transported in the request: audits read it from the source-native GitHub record (issue/PR `created_at`, comment `created_at`, review `submitted_at`, or commit `committer.date`). Runtime-local `startedAt`, `finishedAt`, command durations, and checkpoint `createdAt` remain separate execution telemetry; they are not duplicate event identity timestamps. A same-task resumption keeps the same task ID and durable reservation but receives new execution and event IDs. A new session does not take ownership merely by starting; only an explicit owner-authorized transfer changes the reservation owner. No stable agent ID is accepted or recorded.

The request's `timeBudgetSeconds` caps the combined registered command execution time (runner setup and dependency installation are outside this command budget). `outputBudgetBytes` caps combined stdout/stderr logs. `fileBudget` caps distinct requested and registered output paths. These budgets supplement—not replace—the existing 30-minute per-command timeout, 2-MiB patch cap, and 100-file/40-MiB evidence cap.

After result finalization, the trusted control plane writes `checkpoint.json`. The checkpoint records the exact source SHAs, request/task/execution/event correlation, iteration ancestry, applicable workflow run ID, command outcomes, changed paths, errors/limitations, next action, and SHA-256/size for the result and declared artifacts. It does not duplicate the source-native GitHub event timestamp. The workflow then writes the ordinary artifact manifest and runs a separate `verify-checkpoint.js` consumer. That verifier compares the checkpoint against the normalized request, finalized result, actual artifact bytes, and full manifest inventory before upload.

The checkpoint is recovery material, not a persistent runner filesystem and not proof that work has resumed. To continue, download and independently inspect the previous artifacts, verify the checkpoint, reconstruct the relevant task state, and submit a new request against the appropriate exact source SHA. For iteration N+1, supply the previous `executionId` and SHA-256 of the exact `checkpoint.json` bytes as `parentExecutionId` and `parentCheckpointSha256`. A failed or budget-exhausted iteration remains a failure/partial result; its checkpoint is retained to guide diagnosis, not converted into success.

The checkpoint schema is in `schemas/agent-workspace/checkpoint.v1.schema.json`. The downloaded-artifact verifier remains a separate check of the uploaded ZIP digest and extracted file inventory; the in-run checkpoint verifier does not replace it.


## Browser-native development inspection

The `browser-inspection` Level 1 task runs the real allowlisted PWA on an ephemeral loopback-only server and drives it with the checked-in declarative scenario at `scripts/agent-workspace/browser-scenario.json`.

Run it through the existing owner-only workspace dispatch by selecting `browser-inspection`, or locally with `npm run workspace:browser-inspection` after installing the locked dependencies and Chromium. The inspector accepts only a v1 JSON scenario with a bounded viewport and a fixed action vocabulary: same-origin path navigation, click, fill, select, press, wait for visibility, visible-text assertion, and named screenshot capture. It does not accept JavaScript, shell commands, arbitrary URLs, or external page navigation.

The inspector blocks non-loopback network requests, closes unexpected popups, and records console errors, uncaught page errors, failed requests, HTTP errors, and blocked external requests. Recorded URLs omit query strings and fragments. The run is bounded to 25 actions, 10-second per-action timeouts, 120 seconds total, five screenshots, 3 MiB per screenshot, 10 MiB for the trace, and 15 MiB combined screenshot-plus-trace evidence. It always attempts to stop the Playwright trace, close the browser context/browser, and stop the development server.

The task returns `evidence/agent-browser/report.json`, screenshots, and `trace.zip` through the existing artifact manifest/checkpoint pipeline. The report is diagnostic evidence, not independent proof; inspect the trace and screenshots, then run the separate artifact and checkpoint verifiers. The checked-in smoke scenario uses only synthetic empty local state and asserts the dashboard heading and local-storage status.

## Durable reservation-bound commit apply

Workspace execution remains read-only and returns a verified patch artifact. A separate owner-triggered workflow applies that artifact and advances the task's durable checkpoint. The workflow does not activate an AI session; it only performs deterministic validation and Git operations after an owner manually invokes it.

- A reservation belongs to the DAG task, not to a workflow run or agent session. It persists across interruption and same-task resumption. There is no TTL, heartbeat, renewal, or time-based takeover. A later manually activated session resumes the same task reservation; only an explicit owner-authorized transfer changes reservation ownership.
- The reservation registry's `audit[].occurredAt` is retained as a distinct internal authority-state transition time; it is not a duplicate issue/PR/comment/commit event timestamp. The GitHub commit that persists each registry mutation has its own native committer timestamp. Do not copy reservation timestamps into `agent-event` metadata or commit trailers.
- Keep three SHA values distinct: `sourceSha` is the immutable task base; `targetBranchSha` is the initial task-branch head captured when the reservation is created; `checkpointSha` is the current verified task-branch head. The workspace request's `commitSha` is the current `checkpointSha` used to generate the patch. The task metadata `checkpoint.base` must match immutable `sourceSha`.
- On a new task reservation, `targetBranchSha` and `checkpointSha` begin at the live task-branch head. On same-task resumption, the immutable reservation identity and `targetBranchSha` remain unchanged while `checkpointSha` advances only after a verified commit. Before workspace execution, the live branch head must equal the recorded checkpoint. If it is ahead, the workspace workflow fails closed and directs the owner to checkpoint reconciliation.
- The owner-only `.github/workflows/agent-commit-apply.yml` workflow consumes the exact artifact from a successful owner-triggered `agent-workspace.yml` run. It verifies the artifact ZIP digest and file manifest, live issue/task metadata, active reservation ID and fencing token, immutable source SHA, current checkpoint SHA, task branch, and exact reserved write set. A separate preflight reads the repository variable `AGENT_COMMIT_APPLY_ENABLED`; the resolve and write jobs run only when its value is exactly `true`. If the variable is absent or any other value, the workflow records that the writer is disabled and starts no repository-write job. Keep it unset until #500's cross-run reservation acceptance and the required typed event-provenance acceptance (#522/#534) pass.
- The writer applies the patch to the exact current checkpoint, computes the resulting Git tree, and creates a single-parent commit. Commit trailers bind the task ID, reservation ID, fencing token, immutable source SHA, initial target branch SHA, previous checkpoint SHA, execution/event IDs and run ID; GitHub's native committer timestamp remains on the commit record and is not copied into trailers.
- The writer pushes with `--force-with-lease=refs/heads/<branch>:<checkpointSha>`. This is an exact-old-checkpoint compare-and-swap, not an arbitrary force update. The writer verifies the remote ref resolves to the created commit before requesting checkpoint advancement.
- The reservation authority independently verifies the remote branch head, exact direct parent, commit trailers, isolated writer identity, committer timestamp, and every changed path against the reserved write set before advancing `checkpointSha`. The reservation is not released when the writer finishes; release remains a separate explicit owner-authorized task lifecycle action.
- If a writer stops after pushing but before the reservation checkpoint advances, the owner can invoke the same workflow without a `source_run_id`. The workflow accepts only a direct-child commit whose reservation ID, fencing token, source SHA, initial target SHA, previous checkpoint, provenance trailers, and changed paths match the active reservation. It then advances the checkpoint without needing the possibly expired artifact. Any unrelated branch movement fails closed.
- Resource-only reservations with an empty code write set have no commit target and must never reach this writer.
- The task subprocess never receives the writer credential. Only the isolated owner-triggered writer job receives `contents: write`, `actions: read`, and `issues: read`; workflow-wide permissions remain read-only. The repository owner has granted standing approval for this narrowly scoped permission family.

### Root-commit path inspection

The trusted commit-apply verifier enumerates changed paths with Git's root-aware diff-tree mode. A synthetic repository whose first commit adds a file must report that file as a changed path; omitting `--root` would silently produce an empty path list and invalidate the commit's reserved-write-set comparison.

Nested task branch refs are resolved as slash-delimited GitHub ref path segments for both the pre-commit and post-push verification reads. Both reads must address the same full ref before and after the exact-old-checkpoint push.

Resource-only reservations still carry exact immutable `sourceSha` and `targetBranchSha` metadata for deterministic identity and checkpoint validation. They have no code write target: the commit-apply planner requires a non-empty code write set and refuses them before inspecting or modifying a Git ref.
