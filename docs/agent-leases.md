# Durable task reservations

## Authority and activation invariant

AI agent sessions are started only by explicit user activation. GitHub Actions may validate, rank, persist, publish queues, and notify; it must never activate or reactivate an agent. Sessions are disposable execution attempts. Durable ownership belongs to the DAG task.

## State separation

- Durable task reservations use the dedicated `agent-reservations` ref, which stores only `registry.json` and is never merged into product `main`.
- The contract is `scripts/agent-reservation-registry.js`; the persisted shape is `schemas/agent-reservation-registry.v1.schema.json`; the state-only CAS adapter is `scripts/agent-reservation-authority.js`.
- The owner-only reusable workflow is `.github/workflows/agent-reservation-authority.yml`. It supports acquire/resume/transfer/release only. The old expiring lease schema, registry, authority module, and reusable workflow have been removed.
- Workspace preflight now captures the exact task-branch head and acquires/resumes the durable task reservation. The workspace flow has no renewal watcher or time-based release.
- Each registry transition reads the exact ref head, validates current state, creates a single-parent commit, and advances the ref without force. A non-fast-forward response causes a full re-read and re-evaluation; bounded retries fail closed.

## Durable identity and resource ownership

A reservation is identified by the DAG `taskId`, not a workflow run or session. It records the durable task owner, task branch, immutable source SHA, initial target branch SHA, canonical write paths, shared resources, request digest, fencing token, and last verified branch-commit checkpoint.

- A repeated request for the same task and same immutable request resumes the existing reservation. Elapsed time and session identity do not change ownership.
- A changed owner or changed resource declaration cannot silently replace an existing reservation.
- A session may process several DAG nodes sequentially, but each node has its own reservation and write set.
- Issue/task ownership and file/shared-resource ownership are separate concerns.
- Exact and ancestor/descendant path overlap conflicts; matching shared resources conflict. Disjoint reservations may coexist.
- Protected control-plane refs and `.git` metadata paths cannot be reserved as task write targets.

## Checkpoints, transfer, and release

The initial checkpoint SHA equals the exact task-branch head captured at reservation acquisition; the original source SHA remains immutable as the patch-generation input. After the isolated writer commits a verified patch to the reserved task branch, it advances the reservation checkpoint to that exact new commit SHA using the prior checkpoint SHA and current fencing token. A stale fencing token or stale checkpoint is rejected.

If the branch commit succeeds but registry advancement is interrupted, the next session must reconcile the branch head by verifying the new commit is a direct descendant of the recorded checkpoint and that its changed paths are within the reservation before advancing the registry. It must never guess, overwrite, or infer ownership from elapsed time. The task branch commit is the durable checkpoint; Actions artifact retention is not a checkpoint store.

A reservation persists across interruption. There is no TTL, heartbeat, renewal, expiry, watcher polling, or time-based takeover. Ownership changes only through an explicit owner-authorized transfer that names the exact current checkpoint and increments the fencing token. Release requires explicit owner authorization, the exact current checkpoint, and a terminal disposition (`completed` or `abandoned`). The audit trail records every state transition.

## Remaining integration boundary

The workspace preflight/acquire path now uses durable reservations. The isolated commit writer (#508 / PR #541) still needs migration to verify reservation ID, current fencing token, checkpoint SHA, source SHA, target branch SHA, and actual changed paths before applying a patch; it must advance the reservation checkpoint after a successful branch commit and reconcile interruption between branch push and registry update. Production commit application remains disabled until that writer migration and exact-head acceptance checks pass.

Source SHA identifies the patch-generation input; target branch SHA identifies the exact task-branch integration base. Both are bound into the immutable reservation request digest.
