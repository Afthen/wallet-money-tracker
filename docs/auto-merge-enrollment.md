# Automatic pull-request merge enrollment

The repository enrolls eligible pull requests in GitHub Auto-merge only after the task graph explicitly holds the main merge gate. The trusted workflow runs from the default branch and is triggered by owner-authored task-issue edits and completed required-check workflows. It does not use `pull_request_target`.

## Enrollment conditions

The workflow listens for owner-authored `issues.edited` events and completion of:

- Regression tests
- Agent task graph audit
- Branch lifecycle audit
- Deterministic UI quality

For either event, it requires a matching open task issue whose integration metadata has:

- `status: "held"`
- `eligible: true`
- `mergeGate: "held"`
- An exact `pullRequest` number and `headSha`

It then verifies the PR is open, non-draft, targets `main`, belongs to this repository, and has the exact recorded head SHA. It re-reads all four required check runs for that SHA and enrolls only when each latest run is completed successfully.

Missing, ambiguous, stale, fork-originated, draft, unheld, or unsuccessful candidates are skipped safely. Repeated events are serialized by issue/commit identity and already-enrolled PRs are left unchanged.

## Security boundary

- The workflow runs from the trusted default branch.
- It does not check out PR code, download artifacts, restore PR caches, or execute branch contents.
- It uses only task metadata, GitHub event metadata, and GitHub API reads before invoking GitHub Auto-merge.
- The issue-edit path accepts only owner-authored edits.
- Its token is limited to `contents: write`, `checks: read`, `issues: read`, and `pull-requests: write`.
- GitHub remains responsible for required checks, branch protection, and merge-queue policy.
- The workflow never uses `--admin`, direct merge, or a protection bypass.

Because it does not use `pull_request_target`, it does not require a repository-specific exception to GitHub's public-repository default event policy.

Runtime acceptance is tracked in issue #577. Draft smoke-test PR #580 verifies that the workflow does not enroll drafts; after its task gate is held, the PR is marked ready for review and a required check is rerun, the completed-check event must enroll it in GitHub Auto-merge.
