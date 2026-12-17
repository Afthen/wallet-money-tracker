# Durable task reservations

## Authority and activation invariant

AI agent sessions are started only by explicit user activation. GitHub Actions may validate, schedule, publish queues, persist state, and notify; they must never attempt to activate or reactivate an agent. Sessions are disposable execution attempts. Durable ownership belongs to the DAG task.

## State separation

- Legacy expiring lease state remains on `agent-leases` only for compatibility while consumers migrate. It is not the new ownership contract.
- Durable task reservations use the dedicated `agent-reservations` ref, which contains exactly one `registry.json` file and is never merged into product `main`.
- The pure contract is `scripts/agent-reservation-registry.js`, persisted shape is `schemas/agent-reservation-registry.v1.schema.json`, and the state-only CAS adapter is `scripts/agent-reservation-authority.js`.
- Each registry transition reads the exact ref head, validates current state, creates a single-parent commit, and advances the ref without force. A non-fast-forward response causes a full re-read and re-evaluation; bounded retries fail closed.

## Durable identity and resource ownership

A reservation is identified by the DAG `taskId`, not a workflow run or session. It records durable task owner, branch, source SHA, canonical write paths, shared resources, a request digest, a fencing token, and the last verified checkpoint.

- A repeated request for the same task and same immutable request resumes the existing reservation. Elapsed time and session identity do not change ownership.
- A changed owner or changed resource declaration cannot silently replace an existing reservation.
- A session may process several DAG nodes sequentially, but each node has its own reservation and write set.
- Issue/task ownership and file/shared-resource ownership are separate concerns.
- Exact and ancestor/descendant path overlap conflicts; matching shared resources conflict. Disjoint reservations may coexist.

## Checkpoints, transfer, and release

The initial checkpoint SHA must equal the exact target branch head captured at reservation acquisition; the original source SHA remains immutable as the patch-generation input. After the isolated writer commits a verified patch to the reserved task branch, it advances the reservation checkpoint to that exact new commit SHA using the prior checkpoint SHA and current fencing token. A stale fencing token or stale checkpoint is rejected. If the branch commit succeeds but registry advancement is interrupted, the next session must reconcile the branch head by verifying the new commit is a direct descendant of the recorded checkpoint and that its changed paths are within the reservation before advancing the registry; it must never guess or overwrite.

A reservation persists across interruption. There is no TTL, heartbeat, renewal, expiry, or time-based takeover. Ownership changes only through an explicit owner-authorized transfer that names the exact current checkpoint and increments the fencing token. Release requires explicit owner authorization, the exact current checkpoint, and a terminal disposition (`completed` or `abandoned`). The audit trail records every state transition.

## Migration boundary

The new registry and CAS authority are an additive vertical slice; existing workspace dispatch, `agent-lease-authority.js`, watcher workflows, and commit writer still consume the legacy expiring lease API until migrated. Do not treat legacy expiry/takeover tests as acceptance of the durable model, and do not enable production writes until the reservation authority, workspace preflight/resume path, and isolated writer validate the same reservation identity and fencing state end-to-end.

Source-SHA versus target-branch-SHA remains a necessary distinction: source SHA identifies patch-generation input; target SHA identifies the exact integration base. The target SHA must be included in the durable reservation/checkpoint contract before commit application is enabled.
