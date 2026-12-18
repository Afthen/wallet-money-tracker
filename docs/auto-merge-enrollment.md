# Automatic pull-request merge enrollment

The repository automatically enrolls non-draft pull requests in GitHub Auto-merge. The trusted `pull_request_target` workflow runs from the base branch and does not check out or execute pull-request code.

- Draft pull requests are skipped until the `ready_for_review` event.
- Non-draft pull requests are enrolled with `gh pr merge --auto --squash`.
- The workflow token receives only `contents: write` and `pull-requests: write`, which are required for the GitHub auto-merge mutation.
- GitHub remains responsible for required status checks, branch protection, and merge-queue policy.
- The workflow never uses `--admin`, direct merge, or a protection bypass.

Runtime acceptance is tracked in issue #577. It requires a draft event to start and skip enrollment, followed by a ready-for-review event that starts the enrollment step successfully.
