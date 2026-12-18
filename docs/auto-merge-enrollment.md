# Automatic pull-request merge enrollment

The repository enrolls eligible pull requests in GitHub Auto-merge after the required checks complete successfully. The enrollment workflow is triggered by trusted `workflow_run` events from the default branch, not by `pull_request_target`.

## Eligibility

The workflow listens only for completion of:

- Regression tests
- Agent task graph audit
- Branch lifecycle audit
- Deterministic UI quality

It then resolves the open pull request associated with the exact head commit and verifies that:

- The source workflow run was a successful `pull_request` run from this repository.
- The PR is open, non-draft, targets `main`, and its head SHA exactly matches the completed workflow run.
- All four required checks are completed successfully on that same SHA.
- Exactly one matching PR exists.

Missing, ambiguous, stale, fork-originated, draft, or unsuccessful candidates are skipped safely. Repeated events are serialized by head SHA and already-enrolled PRs are left unchanged.

## Security boundary

- The workflow runs from the trusted default branch.
- It does not check out PR code, download artifacts, restore PR caches, or execute branch contents.
- It uses only GitHub event metadata and API reads before invoking GitHub Auto-merge.
- Its token is limited to `contents: write`, `checks: read`, and `pull-requests: write`.
- GitHub remains responsible for required checks, branch protection, and merge-queue policy.
- The workflow never uses `--admin`, direct merge, or a protection bypass.

Because it does not use `pull_request_target`, it does not require a repository-specific exception to GitHub's public-repository default event policy.

Runtime acceptance is tracked in issue #577. Draft smoke-test PR #580 verifies safe skipping; after it is marked ready for review and a required check is rerun, the completed-check event must enroll it in GitHub Auto-merge.
