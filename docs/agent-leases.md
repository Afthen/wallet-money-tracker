# Agent write-set leases

## Purpose

Prevent concurrent agent executions from mutating overlapping repository resources. A lease belongs to a task execution, not to an agent identity. Disjoint write sets may run concurrently; overlapping write sets or shared resources must serialize.

## State location

- Canonical product code remains on `main`.
- Lease state lives on the dedicated `agent-leases` ref.
- The state ref contains only `registry.json`; it is not a product-development branch and must never be merged into `main`.
- The registry is validated against `schemas/agent-lease-registry.v1.schema.json` and the pure invariants in `scripts/agent-lease-registry.js` before every transition.
- The registry is versioned JSON, not YAML.

The registry contains a monotonically increasing `sequence` for fencing tokens, a `revision` for every committed state transition, the active lease set, and a bounded audit history.

## Lease identity and reservation

A lease is bound to:

- `taskId` and `executionId` (the stable identity; no agent ID).
- GitHub Actions `workflowRunId`.
- Exact branch and source commit SHA.
- Canonical, sorted `writeSet` paths.
- Canonical, sorted `sharedResources`.
- A request digest, lease expiry, and monotonically increasing fencing token.

Two leases conflict when their write sets contain the same path or an ancestor/descendant path, or when they reserve the same shared resource. Otherwise they may coexist.

## Atomic state transitions

Every mutation follows the same optimistic concurrency protocol:

1. Read the current `agent-leases` ref head and registry.
2. Validate the schema and re-evaluate the requested transition against that exact state.
3. Build a candidate commit whose sole parent is the exact head just read.
4. Advance the ref with Git Data REST `updateRef(force:false)`.
5. If GitHub rejects the update as non-fast-forward, re-read the new head and repeat the entire validation. Never retry the stale commit and never force-update the ref.

The concurrent-writer proof in workflow run [49585285545](https://github.com/Afthen/wallet-money-tracker/actions/runs/49585285545) demonstrated two sibling commits from one expected parent: exactly one non-force update succeeded, the stale sibling received HTTP 422, the ref pointed to the winner, and the temporary probe ref was removed. Artifact: `agent-lease-cas-proof-49585285545-1`.

The first implementation must keep retries bounded and fail closed when the state cannot be read, validated, or safely advanced.

## Lifecycle

- **Acquire:** reject overlapping active reservations; allow disjoint reservations; assign `sequence + 1` as the fencing token.
- **Renew:** require the exact lease ID and fencing token; reject expired leases and stale tokens.
- **Release:** require the exact lease ID and fencing token; remove only that active lease and append an audit event.
- **Takeover:** expiry alone is insufficient. Verify every owning workflow run by exact run ID and require `status=completed` with a terminal conclusion before removing expired leases. Multiple disjoint expired reservations that conflict with one new request are removed in one registry transition. The new execution receives a strictly higher fencing token.
- **History:** retain a bounded audit trail; never reset the fencing sequence when leases are released or expired.

Initial policy: 30-minute lease TTL, renewed every 10 minutes, with execution-job status polled every 5 minutes. This bounds the steady-state polling rate to 12 job-status requests per active lease per hour and reduces CAS renewal writes; the shared API-budget coordinator in #469 remains necessary before scaling concurrency aggressively. The authority workflow must stop renewing when the associated execution job completes. If the watcher is cancelled or cannot verify the owning run, the lease remains until expiry and a later verified takeover; it must not be released optimistically.

## Workspace execution integration

The Level 1 workspace workflow uses a three-stage control path:

1. **Preflight:** on the default branch and for the repository owner only, validate the same bounded workspace request used by execution. Derive the canonical lease from issue task metadata, explicit file operations, registered generated outputs, and shared resources. The preflight exports the exact request digest and execution/event identity.
2. **Acquire:** when the request reserves paths or shared resources, call the reusable authority workflow and require `acquired=true`. The execution job is gated on this result. Read-only requests with no declared outputs or shared resources bypass lease acquisition.
3. **Execute and watch:** the task job remains read-only. A separate authority watcher starts alongside it, renews the lease while the exact named execution job is active, and releases only after that job completes. If the watcher is interrupted, the lease expires and later takeover still requires authoritative terminal-run verification.

The execution job independently rebuilds the normalized request and compares its request ID, task ID, source SHA, execution ID, event ID, and source-native timestamp against preflight outputs before checking out or modifying the requested source.

## Verified stale-owner takeover probe

The live takeover probe is a separate, owner-only issue workflow. Its seed phase acquires the fixed shared resource `agent-leases-takeover-probe` for 60 seconds and intentionally ends without release. After that workflow is terminal and the TTL has elapsed, the takeover phase waits beyond expiry and calls the existing reusable authority's `acquire` operation. The authority must verify the exact old workflow run is terminal before performing the atomic takeover and assigning a strictly higher fencing token.

A fixed workflow-level concurrency group serializes probe runs. Before the seed mutation, a read-only preflight requires the entire global `activeLeases` array to be empty. After acquisition, the seed record is checked against its exact run ID, lease ID, fencing token, resource, and expiry. The takeover phase waits beyond the fixed TTL, then performs a second read-only pre-mutation preflight: the exact seed run must be terminal-success; the persistent lease must match the supplied IDs/token/resource/expiry and be expired; and the seed must be the only globally active lease. Any mismatch fails before the authority's acquire operation. After takeover, the registry must contain exactly the new lease, and the exact `takeover` and `acquire` audit records must be unique and adjacent in order with a strictly higher token. After release, the entire global `activeLeases` array must be empty and the exact `takeover` → `acquire` → `release` audit records must be unique and strictly ordered. It accepts no caller-defined resource, TTL, write set, or branch. The caller workflow defaults to read-only; only its isolated reusable-authority acquire/release jobs receive `contents:write`. The seed phase deliberately has no release or watcher job. Its read-only verification job prints the exact run ID, lease ID, fencing token, and expiry as copyable JSON in the Actions run summary; the owner copies that record into the separately opened takeover issue without granting the probe issue-write permission.

This proof is sequenced after the 660-second renewal acceptance in #497 and is tracked by #500. It is a bounded verification workflow, not a general-purpose lease-administration interface.

## Permission boundary

- Only the isolated authority job in the reusable lease-authority workflow receives `contents:write` and `actions:read`. The workflow accepts calls only from an owner-triggered `main` workflow and its operational code is hard-bound to the `agent-leases` ref; arbitrary refs and test-ref operations are rejected.
- The preflight job receives `contents:read` and `issues:read`.
- The workspace execution job receives `contents:read` and `issues:read`; task subprocesses receive no GitHub token, Actions runtime token, lease-authority token, or credential-bearing environment.
- No `issues:write`, external credentials, or broad repository administration permissions are required.

GitHub's `GITHUB_TOKEN` permission is repository-scoped, not ref-scoped. The `agent-leases` restriction is therefore enforced by trusted control-plane code, fixed workflow inputs, and strict state-ref validation—not by claiming that GitHub issued a token limited to one ref. The reusable workflow checks out the exact caller SHA only after requiring the caller ref to be `main`; task-supplied branches never provide authority code.


The workspace orchestration and isolated writer are implemented on `feat/403-atomic-write-set-leases` and have passed the read-only lease/workspace suite, including workflow-YAML parsing. The authority has been exercised against the persistent `agent-leases` ref: Level 1 workspace run #49679991807 verified shared-resource acquire/release. The 660-second renewal acceptance passed in #497: persistent-ref fencing token 11 was acquired, renewed after the configured 600-second interval, and released with no active lease remaining. The verified stale-owner takeover proof is queued in #500. Do not describe the complete architecture as E2E-enforced until renewal, takeover, and execution-path acceptance all pass.

## Failure behavior

A successful execution job alone is not sufficient for integration. The complete workspace workflow run must conclude successfully, including the authority watcher. If acquisition is denied, renewal fails, the execution job cannot be authoritatively observed, or release fails, the overall run is not integration-eligible even if the task job produced a local patch artifact. Task subprocesses have no writer token, and integration must consume only artifacts from a successful whole-workflow run.


Fail closed on malformed registry JSON, schema mismatch, unknown run status, stale fencing token, overlapping write set, exhausted CAS retries, or inability to verify the owner run. Do not treat rate-limit deferrals or cancelled workflows as successful lease operations. Preserve checkpoints and retry only after the relevant API budget reset.
