# Trusted main-write authority

The controller is a separate, owner-triggered integration boundary. Task execution remains read-only and has no main-write credential. It consumes the durable task reservation on `agent-reservations`; the legacy `agent-leases` ref is not an authority source.

Before integration it must bind the stable task ID, reservation ID, fencing token, immutable source SHA, last verified checkpoint SHA, exact expected main SHA, candidate SHA, complete reserved write set, and successful required checks for that exact candidate. The candidate must descend from the captured main SHA. Actual changed paths are checked against the reservation, including ancestor/descendant path overlap, and protected control-plane paths are rejected.

The final integration job re-fetches main and reservation state immediately before a normal non-force ref update. GitHub's fast-forward check is the final race barrier: if main moves after preflight, the push fails rather than rewriting history. After the exact candidate is observed on main, the trusted reservation authority advances the task checkpoint. An interrupted checkpoint advance is reconciled from the exact pushed commit; it must never be inferred from elapsed time or workflow identity.

The workflow is intentionally fail-closed. `AGENT_MAIN_WRITE_ENABLED` must equal the literal `true`, and the live cross-run acquire/resume/transfer/release acceptance in #500 must be recorded as passed before the owner enables it. Missing or false means the write job is skipped. The controller never activates an AI session.

The pure validator in `scripts/agent-main-authority.js` is tested independently. The workflow integration must preserve the same checks and must not pass its write token into task code.
