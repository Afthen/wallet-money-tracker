# Commit-trailer remediation

M-11 merge-commit trailers remain mandatory for every assistant-authored PR merged after PR #437.

Remediations are bound in code and data to an explicit exact-PR/exact-merge-SHA allowlist. Historical entries cover PRs #445, #454, #457, #460, #461, #477, and #491. A separately owner-authorized follow-up covers only PR #524 and merge commit f5a41899431d994d9129f9b24d94820cb1954bc841aa5e51e5d67354176492bc. Each record links to that PR's already validated source-native event record; no synthetic event is added and no original commit is rewritten. The code-enforced cutoff is 2026-12-16T07:47:56Z, the exact source-native merge-commit timestamp for PR #524. The audit rejects duplicate entries, metadata mismatches, partial trailers, wrong SHAs, post-cutoff commits, and unlisted commits without trailers.

The original Git commit is never modified. Remediation does not add a synthetic event ID to the global event stream; it references the PR event already recorded and counted by the audit. Future merge commits remain subject to the ordinary four-trailer validation. Adding another exception requires an explicit code-policy change as well as a manifest entry.

A separately owner-authorized, exact-PR/exact-merge-SHA, history-preserving remediation covers PR #702 and immutable merge commit `2cd37f5762affcc941ae86a81cba5d5aff8464b1d3741c5b2284383381d274fd`. It binds that commit only to PR #702's existing timestamp-free schemaVersion 3 event record. The original commit remains unchanged, no synthetic event is created, and future PR merges still require the ordinary trailers.

## Source-commit timestamp correction

A separate, code-enforced cutoff of `2026-12-16T02:00:37Z` and exact PR/SHA allowlist covers only two immutable source commits in PR #481:

- `d4d99e081402d5f0bac7af489eebce48a0d92a089a389c85827a33b9d92d7d0e`: original `Occurred-At` `2026-12-16T02:01:00Z`; source-native committer timestamp `2026-12-16T02:00:34Z`.
- `7eb5306cdcc62c47ee87d1680d96f5311d0a05f4c149c64e6cefea6b2a550799`: original `Occurred-At` `2026-12-16T02:01:01Z`; source-native committer timestamp `2026-12-16T02:00:37Z`.

Each record binds the PR number, exact commit SHA, independently captured source timestamp, original trailer metadata, corrected metadata, and reason. The corrected `Occurred-At` must equal the source-native committer timestamp; task, execution, event, run, and any recorded-at identity fields must remain unchanged. Code contains a separate exact-SHA and timestamp allowlist, so manifest edits cannot expand this exception. Duplicate, wrong-PR, wrong-SHA, altered metadata, altered timestamp, post-cutoff, wildcard, and unreferenced records are rejected.

The audit counts each corrected source commit once under its existing event ID. It does not modify commit objects, create synthetic events, or change the historical merge-commit cutoff and policy above.

A separately owner-authorized, exact-PR/exact-merge-SHA, history-preserving remediation covers PR #719 and immutable merge commit `1a7bcfa5d9ece76a5604350fc4f03fa8711cbb3b9ac9c8dc3460dd2bba826806`. It binds that commit only to PR #719's existing timestamp-free schemaVersion 3 source event. The original commit remains unchanged; no synthetic event or timestamp is introduced.

A separately owner-authorized, exact-PR/exact-merge-SHA, history-preserving remediation covers PR #721 and immutable merge commit `8ed9de41487210e6e19de8bb17154609324106cbe116cb2229bc84cb6edf7a0e`. It binds that commit only to PR #721's existing timestamp-free schemaVersion 3 source event. The original commit remains unchanged; no synthetic event or timestamp is introduced.

A separately owner-authorized, exact-PR/exact-merge-SHA, history-preserving remediation covers PR #738 and immutable merge commit `23b59ca908eef2cfa521af4aa7dd46e7209c1d7ce5b1a84a0f79c1b38ff7c12b`. It binds that commit only to PR #738's existing timestamp-free schemaVersion 3 source event. The original commit remains unchanged; no synthetic event or timestamp is introduced.
