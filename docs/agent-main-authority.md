# Trusted main-write authority

The controller is a separate, owner-triggered integration boundary. Task execution remains read-only and has no main-write credential. It consumes the durable task reservation on `agent-reservations`; the legacy `agent-leases` ref is not an authority source.

Before integration it must bind the stable task ID, exact integration PR, reservation ID, fencing token, immutable source SHA, last verified checkpoint SHA, initial target-main SHA, exact expected current main SHA, candidate SHA, complete reserved write set/shared resources, and successful required checks for that exact candidate. The integration PR must remain open against main at the exact candidate and have no unresolved review threads. The candidate must descend from the captured main SHA. Actual changed paths are checked against the reservation, including ancestor/descendant path overlap, and protected control-plane paths are rejected.

The final integration job rechecks the kill switch, issue metadata, integration PR, review threads, main ref, reservation/fencing state, candidate ancestry, changed paths, and exact-head checks immediately before a normal non-force ref update. The isolated write job receives only contents:write plus read access to the issue, PR, and checks; it never passes the write credential to task code. GitHub's fast-forward check is the final race barrier: if main moves after preflight, the push fails rather than rewriting history. After the exact candidate is observed on main, the trusted reservation authority advances the task checkpoint. An interrupted checkpoint advance is reconciled from the exact pushed commit; it must never be inferred from elapsed time or workflow identity.

The workflow is intentionally fail-closed. `AGENT_MAIN_WRITE_ENABLED` must equal the literal `true`, and the live cross-run acquire/resume/transfer/release acceptance in #500 must be recorded as passed before the owner enables it. Missing or false means the write job is skipped. The controller never activates an AI session.

The pure validator in `scripts/agent-main-authority.js` is tested independently. The workflow integration must preserve the same checks and must not pass its write token into task code.


## Task/PR traceability

A task candidate is not eligible merely because a branch and reservation exist. The task metadata must name its exact integration PR, and that same-repository PR must target main at the exact candidate SHA. The PR body must reference the owning task issue so the branch-lifecycle audit can resolve the active branch to a durable DAG node. The controller rechecks the PR head repository, branch, SHA, and unresolved review threads immediately before main mutation. An unlinked active PR is a traceability failure, not an implicit orphan-cleanup candidate.
