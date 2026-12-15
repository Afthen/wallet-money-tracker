# Commit-trailer remediation

M-11 merge-commit trailers remain mandatory for every assistant-authored PR merged after PR #437.

The sole remediation is bound in code and data to PR #445 and merge commit 78f2a6ddb90bd39b6008700270d13fb6b76cc226bd028dcb743f1516d209a87c. It links to the PR's already validated source-native event record and is constrained by a fixed historical cutoff of 2026-12-15T08:41:27Z. The audit rejects duplicate entries, metadata mismatches, partial trailers, wrong SHAs, post-cutoff commits, and unlisted commits without trailers.

The original Git commit is never modified. Remediation does not add a synthetic event ID to the global event stream; it references the PR event already recorded and counted by the audit. Future merge commits remain subject to the ordinary four-trailer validation. Adding another exception requires an explicit code-policy change as well as a manifest entry.
