# Durable work and execution event contract

## Repository activation boundary

The wallet-money-tracker repository began enforcing the canonical M-11 event contract when the CORE_RULES snapshot PR #380 merged. The source-native GitHub `merged_at` value is **2026-12-14T14:24:32Z**. The activation PR and its snapshot commit are the transition itself; the audit does not retroactively require metadata on records created before this boundary.

The audit derives this timestamp from PR #380 on every run. If that source record is missing or no longer reports a merge timestamp and merge commit, validation fails closed rather than guessing.

## Durable identifiers

- `taskId` identifies the durable work item. It remains stable when execution is retried, resumed, or transferred.
- `executionId` identifies one bounded execution attempt. A later attempt gets a fresh value. Multiple events produced by the same attempt may share it.
- `eventId` identifies one event and must be globally unique across audited records, except that identical metadata may be repeated on multiple intermediate commits from the same PR and execution.
- `runId` identifies the applicable external GitHub Actions run. It is `null` when the event did not originate from a workflow run.
- `agentId` is forbidden. No persistent worker identity is generated, accepted, or used for task ownership or concurrency control.

Historical schemaVersion 1 example (retained for compatibility; new records use schemaVersion 3 and omit `occurredAt`):

````text
<!-- agent-event:v1 -->
```json
{
  "schemaVersion": 1,
  "taskId": "issue-376",
  "executionId": "exec-m11-376-example",
  "eventId": "evt-m11-376-example",
  "occurredAt": "2026-12-14T14:53:16.442Z",
  "runId": null
}
```
<!-- /agent-event:v1 -->
````

## Source-authoritative time

New event records carry identity and correlation only. GitHub `created_at`, `submitted_at`, and commit `committer.date` are the authoritative event times and are read directly by audits. Typed `agent-event:v2` envelopes may contain identity-only records; historical v2 records with `occurredAt` and `recordedAt` remain readable through a legacy-only parser path. For new v2 records, the exact event key set is `taskId`, `executionId`, `eventId`, `runId`, `sourceType`, and `sourceId`; timestamp keys are not emitted. New producers must never copy either timestamp into metadata. Legacy records may still contain `occurredAt`; it is validated against the corresponding source-native field but is never emitted for new records:

- Issue and pull-request creation events use GitHub `created_at`.
- Commit events use the commit's native committer timestamp.
- Workflow-run events use the workflow run's `created_at`.

Do not add an agent-maintained timestamp to duplicate GitHub event time. New schemaVersion 3 event records omit both `occurredAt` and `recordedAt`; the event time and any later recording time are represented by GitHub's source-native fields. New single-source issue and pull-request records should use schemaVersion 3; typed v2 envelopes remain supported for historical linked issue/PR records and now allow identity-only events. If delayed ingestion must be represented, record a separate GitHub comment/review event and use its native `created_at`/`submitted_at`, not a manually entered timestamp. Legacy `occurredAt` and `Recorded-At` values remain read-only compatibility data and are validated against their source-native records.

All source-native timestamps must be valid UTC RFC 3339 values ending in `Z`. Offset timestamps and local-time strings are rejected.

## Provenance and actor fields

The audit uses the explicit `<!-- authored-by:assistant -->` marker to classify assistant-authored issues, pull requests, issue comments, PR conversation comments, submitted PR reviews, and inline review comments. GitHub author and workflow actor logins are retained as source evidence, but are not treated as stable worker identities and are not used to infer whether a person or execution produced work.

The deterministic audit covers issue and pull-request bodies, all source-native comment/review objects on repository issues and pull requests, commits associated with assistant-marked pull requests, and workflow runs referenced by task integration check records. It does not infer authorship from account names.

## Comment and review correlation

The repository snapshot captures all pages of these source-native GraphQL connections:

- Issue and PR conversation comments: `Issue.comments` / `PullRequest.comments`, using GitHub `createdAt` as the event time source.
- Submitted pull-request reviews: `PullRequest.reviews`, using GitHub `submittedAt` as the event time source. Pending, unsubmitted reviews are not events and are excluded.
- Inline pull-request review comments: `PullRequest.reviewThreads.comments`, using GitHub `createdAt` as the event time source.

Each normalized record retains its numeric GitHub database ID, kind, parent issue/PR number, body, source author login, and source-native timestamp. Root and nested connections are paginated in bounded pages of 100, with additional pages batched into bounded GraphQL queries. This avoids a REST request per issue/PR and keeps the audit below the installation's REST rate limit. A malformed response, missing cursor, or page-limit exhaustion fails the snapshot instead of silently truncating it. Pre-activation comments and reviews are immutable historical evidence and are not retroactively subjected to the current event schema. For post-activation records, the audit rejects invalid or duplicate source IDs, unknown parent references, missing timestamps, malformed event blocks, missing metadata on assistant-authored records, and event IDs reused across any audited body, commit, comment, or review.

For a submitted review, the audit reads `submitted_at`; for comments and inline review comments, it reads `created_at`. New metadata contains no timestamp to compare or copy.

## Commit correlation

Canonical PR merge commits for assistant-authored PRs must carry these trailers beginning with the commit-trailer enforcement activation PR (#437). PR #437 is the first enforced merge and must include the trailers itself; every later assistant-authored merge must do the same. Earlier merges, including superseded unmerged candidates #400 and #413, are retained as historical records and are not retroactively required to contain immutable commit trailers:

- `Task-Id`
- `Execution-Id`
- `Event-Id`

`Run-Id` is included only for a workflow run in this repository. A run from another repository uses `Run-Reference: owner/repo#id`, which is parsed into schemaVersion 3 `runCorrelation` metadata with local `runId: null`. New commit trailers contain identity/correlation fields only and never emit `Occurred-At` or `Recorded-At`, even when the source PR body is a legacy v1/v2 record. Legacy `Recorded-At` and `Occurred-At` trailers remain readable and are checked against GitHub `committer.date`; their absence from a new merge commit does not alter event identity or provenance. A merge commit may mirror the exact event metadata from its own PR body: this is the same source event represented in two places, not a second event. The audit permits that mirror only when task ID, execution ID, event ID, and run correlation match exactly and the prior record belongs to that same PR. Legacy manual timestamp fields are independently validated when present but are not part of event identity. One owner-authorized bootstrap remediation is additionally bound to PR #491 and merge SHA `41e83c8887d65aef82a5d5eeec9845d0505ce9276c5e5d747872b031e5359527`; it preserves the immutable bootstrap merge and its exact PR event record. A separate owner-authorized, exact-PR/exact-merge-SHA history-preserving remediation is bound to PR #761 and merge SHA `2ace0f14e9cbf70a32956db433a86cfc7226dd078fd642761281cb0df4e639b0`; it binds the canonical E-21 snapshot merge to PR #761's existing timestamp-free schemaVersion 3 event record. Neither remediation rewrites history, adds timestamps, or creates a general waiver. The fixed remediation cutoff is `2026-12-16T01:00:22Z`; the allowlist remains exact-PR/exact-SHA and does not create a general waiver. Reusing an event ID across any other source record or with mismatched metadata remains an error.

Intermediate commits may be correlated through their containing pull request, provided the snapshot retains the PR-to-commit link and each commit's source-native author/committer timestamps. If an intermediate commit includes any M-11 trailer, the full required trailer set must be valid; partial or duplicate trailer keys fail. Multiple commits from the same PR may repeat one event ID only when they carry the exact same taskId, executionId, eventId, runId, and recordedAt tuple. This models one execution event represented on several commits, not several new events. The allowance is scoped to the same PR's intermediate commits; reuse in another PR or issue/PR/comment/review record, a different execution, or any mismatched metadata remains a duplicate-event error. A PR-body event and its merge-commit mirror retain their separate exact-match rule.

## Workflow-run correlation

The existing `agent-task:v1` integration `checks` array remains the authoritative link to CI evidence. Each `runId` is resolved through GitHub's workflow-run API and checked against the recorded logical check label, head SHA, conclusion, completion state, source-native run timestamp, and associated pull request where GitHub supplies that relationship. When a workflow run has been rerun, `runAttempt` identifies the exact attempt; the snapshot fetches and validates that attempt rather than confusing the latest run conclusion with an earlier successful attempt. A separate optional `workflowName` field can assert the actual GitHub Actions workflow name; logical check labels are not assumed to equal workflow names.

The audit does not create a second execution diary. It validates the existing task integration evidence against the external run identified by `runId`.

## API budgets, immutable evidence cache, and resumable capture

Both task-graph and branch-lifecycle audits use the same rate-aware GitHub API client.

- GraphQL and REST failures are classified as primary rate-limit exhaustion, secondary rate limits, transient server failures, or non-retryable client errors.
- Primary limits honor the source reset time. The client waits at most once when the reset is within 30 seconds; otherwise it defers with the reset time instead of polling or retrying in a loop.
- Secondary limits honor `Retry-After`. Transient 5xx/timeout failures use bounded exponential backoff with jitter. Retry count and delay budgets are finite.
- The client reserves a safety budget before starting another GraphQL or REST request. When the reserve is reached, capture is deferred rather than starting a query that is unlikely to complete.
- A deferred capture never writes or validates a partial task/event snapshot. The workflow records an explicit failure summary and saves a checkpoint for rerunning the same workflow run.

The shared immutable evidence cache contains only PR commit inventories keyed by exact PR number and head SHA, and completed workflow-run records keyed by run ID, head SHA, and exact attempt. Event-only completed run records may be reused when their source identity is known. The cache is versioned, repository-scoped, bounded by entry count and serialized bytes, and saved to the shared Actions cache only from canonical `main`. PR workflows may restore the main cache but do not publish shared cache entries. Invalid, missing, stale, or mismatched entries are fetched from GitHub again.

Mutable issues, PR state, changed-file lists, comments, submitted reviews, inline review comments, review threads, and merge-queue state are never placed in the shared evidence cache; they are read live on every new audit.

Both direct audit callers are deliberately thin and exactly match the canonical templates under `.github/audit-caller-templates/`, whose SHA-256 digests are recorded in `agent-audit-caller-manifest.json`. Each invokes its reusable core pinned to `@main`; the core runs with read-only permissions, checks out trusted default-branch code, and verifies that a direct PR's caller workflow at the exact head SHA matches the canonical template hash before auditing. No pull-request-controlled workflow steps or code execute inside a reusable core. **Direct `pull_request` triggers remain enabled on both callers** because they publish the required task-graph and branch-lifecycle check runs against the exact PR head SHA. A `workflow_run` wrapper's own check run is associated with its default-branch workflow execution SHA, not the source PR head; it cannot replace an exact-head required check without a separate check-writing authority, which is intentionally not granted. The wrappers remain post-CI corroboration: they preflight the source run, associated open PR, exact current head, and both latest successful Regression/UI runs before invoking the same read-only cores. Their results are supplemental and must not be recorded as PR-head check evidence. The wrappers use PR-scoped concurrency with `cancel-in-progress: false`; an in-flight audit is never cancelled by the other named workflow completing. Both repository-wide callers use `cancel-in-progress: false`: an in-flight full snapshot is allowed to finish, and GitHub retains the newest pending repository event. Since each run captures a complete current-state snapshot, that pending run reconciles intervening push, issue, branch-create, and branch-delete changes without cancelling an in-flight main-push audit. There is no wildcard `workflow_run` fallback and neither wrapper can recursively trigger itself. The task-graph direct caller runs on main pushes, pull requests, and issue/comment/review events; its workflow-run wrapper supplies post-CI corroboration. Branch-lifecycle direct inventory runs on main pushes, pull requests, branch create/delete events, issue events, and a six-hour schedule. Its trusted core skips only issue-only events and executes for pull_request so the required branch-lifecycle check is attached to the exact PR head; its workflow-run wrapper supplies post-CI corroboration. All callers and wrappers have read-only contents, issues, pull-request, and Actions permissions. None uses `pull_request_target`, checks out PR-head code, or grants write permissions.

A separate query-response checkpoint supports continuation of an interrupted workflow run. It is scoped to the exact repository, workflow run/event identity, trusted validator source SHA, audited subject SHA, and target-branch SHA (checkpoint schema v2), and expires after one hour. It stores successful GraphQL query responses keyed by the exact query and variables. When a rate-limited run is rerun, those completed responses are replayed and capture continues at the first query not yet completed. A checkpoint from a different event, source SHA, target SHA, schema version, or completed snapshot is discarded. This checkpoint is not shared between events and does not replace source-native evidence; it only resumes the same interrupted snapshot.

The workflow summary records live GraphQL cost/remaining budget, REST budget observations, retries by failure class, query-checkpoint hits, immutable-cache hits/misses, and the reset/defer time. The retry path does not require a self-hosted runner, extra GitHub permissions, or an external cache service.

## Structured parsing and relationship evidence

Queued planning tasks may use the explicit checkpoint branch sentinel `plan-only` only when their write set and shared-resource reservations are empty and they have no integration record. This sentinel does not reserve a Git branch and multiple such queued tasks may coexist. Active, ready, or write-reserving tasks must identify a real isolated branch.


Task and event records are not extracted from arbitrary prose. The parser requires one unambiguous top-level start/end marker pair, ignores marker-like text inside Markdown code fences, then requires exactly one closed fenced JSON block and passes its contents directly to `JSON.parse`. The resulting object is validated against the versioned task/event contract and the task-graph invariants. Duplicate, reversed, nested-in-example, incomplete, or malformed records fail closed.

Commit metadata is read as exact key/value trailers from the final commit-message paragraph. Only known trailer keys are accepted; duplicate keys are reported rather than silently choosing one. Identifier, decimal run ID, SHA, and timestamp fields are checked with explicit character, length, and calendar rules.

For pull-request relationships, GitHub's GraphQL `closingIssuesReferences` connection is the authoritative source for issues that the PR closes. The snapshot requires complete relationship data and fails closed if that bounded connection is incomplete. The separate human-authored `Superseded by #N` convention is scanned with a bounded Markdown-aware character scanner: code fences and inline code are ignored, and only complete positive integer references with token boundaries are accepted. Free-text scanning is not used as a substitute for GitHub's native close relationship.

Regular expressions may still be appropriate for simple declarative lexical constraints in a schema, but they are not used to parse nested metadata, fenced Markdown, commit trailers, or relationship structure.

## Enforcement

The Agent task graph workflow captures a read-only snapshot of issues, pull requests, all paginated issue/PR conversation comments, submitted reviews, inline review comments, associated commits, merge commits, and referenced workflow runs. The task graph validator then runs both hierarchy/write-set/merge-queue checks and the M-11 event audit. Missing source records, incomplete pagination, malformed metadata, duplicate event IDs, inconsistent timestamps, unlinked workflow runs, or missing merge trailers fail the deterministic check.
