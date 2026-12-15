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

Initial policy: 15-minute lease TTL, renewed every 5 minutes. The authority workflow must stop renewing when the associated execution job completes. If the watcher is cancelled or cannot verify the owning run, the lease remains until expiry and a later verified takeover; it must not be released optimistically.

## Permission boundary

- Only the dedicated lease-authority workflow jobs receive `contents:write`.
- The authority job may use `issues:read` and `actions:read` to bind the lease to issue metadata and verify the owning run.
- Ordinary task execution jobs remain `contents:read`.
- Task subprocesses receive no GitHub writer token, lease-authority token, or credential-bearing environment.
- No `issues:write`, external credentials, or broad repository administration permissions are required.

The authority workflow must use trusted control-plane code from `main`, not scripts or workflow definitions supplied by the task branch. The task runner receives only non-secret lease metadata needed for checkpoint validation; the fencing token is checked by the control plane, not delegated as a writer credential.

## Failure behavior

Fail closed on malformed registry JSON, schema mismatch, unknown run status, stale fencing token, overlapping write set, exhausted CAS retries, or inability to verify the owner run. Do not treat rate-limit deferrals or cancelled workflows as successful lease operations. Preserve checkpoints and retry only after the relevant API budget reset.
