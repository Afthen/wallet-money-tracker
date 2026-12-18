# Automatic pull-request merge enrollment

The repository automatically enrolls non-draft pull requests in GitHub Auto-merge. The trusted `pull_request_target` workflow runs from the base repository's default branch and does not check out or execute pull-request code.

- Draft pull requests are skipped until the `ready_for_review` event.
- Non-draft pull requests are enrolled with `gh pr merge --auto --squash`.
- The workflow token receives only `contents: write` and `pull-requests: write`, which are required for the GitHub auto-merge mutation.
- GitHub remains responsible for required status checks, branch protection, and merge-queue policy.
- The workflow never uses `--admin`, direct merge, or a protection bypass.

## Required public-repository Actions policy

GitHub blocks `pull_request_target` by default in public repositories. A repository administrator must explicitly allow this event for the trusted enrollment workflow:

1. Open **Settings → Actions → Policies** for this repository.
2. Create a workflow execution policy targeting only `.github/workflows/auto-merge-enrollment.yml` in `Afthen/wallet-money-tracker`.
3. Allow the `pull_request_target` event for that policy.
4. Restrict allowed actors to the repository owner (or the smallest trusted maintainer set), and set enforcement to **Active**.
5. Do not enable `pull_request_target` globally for unrelated workflows.

This narrow exception is justified because the workflow uses only the trusted base-branch definition, reads PR metadata from the event, and calls GitHub's auto-merge API. It never checks out or executes PR code.

Runtime acceptance is tracked in issue #577. It requires a draft event to start and skip enrollment, followed by a ready-for-review event that starts the enrollment step successfully.
