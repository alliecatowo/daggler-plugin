# Independent pull request review

GitHub protects `main` with the `check` workflow job and one qualifying approval. A changed head invalidates an approval for an older head. Read the active branch rules and the PR before acting. Preserve drafts and use the repository’s normal merge controls.

## Ready a PR

1. Confirm the PR is open, same-repository, ready, and targets `main`. Record its head SHA. Check for an existing Claude run for that head and a current approving review or change request.
2. Opening, reopening, marking ready, or pushing a new head triggers `Claude Code Review`. If a ready branch needs the latest base, merge it normally and record the new head and its CI and review runs. If a reviewer run failed for a transient reason, rerun that exact event while its head and base still match. Avoid duplicate triggers and empty commits.
3. Claude reviews up to 120,000 bytes of the merge-base Git diff. Measure with `git diff --no-ext-diff --no-textconv --find-renames origin/main...HEAD | wc -c`. If over the limit, use a qualified independent reviewer or coherent, separately tested PRs below the limit. CI and reviewer changes also require independent manual review. A failed or incomplete review leaves the normal approval requirement in place.

## Verify and merge

Check the PR head, GitHub’s `reviewDecision`, and the required job conclusion. Claude’s review is submitted as `github-actions[bot]` and carries its reviewed commit. GitHub decides whether the approval qualifies. A review workflow can succeed after posting a change request, so inspect the actual review state. Address actionable findings and verify CI and review on the new head.

Enable GitHub auto-merge separately where the repository allows it and where doing so respects the release’s approval and check conditions. For an immediate authorized merge, use the expected-head option (`gh pr merge --match-head-commit <reviewed-head>`) after the qualifying approval and required CI success. Read back the merge commit, then verify the existing deployment and its revision. Keep the issue open until the feature’s host verification is recorded.

The reviewer checks out the exact base, fetches PR Git objects, and treats changed content as data. The review job has read-only GitHub access. Only the publisher can submit a review, and it checks the live head and base before acting. It leaves any existing same-head Claude decision in place, including a dismissed decision. If a stale or dismissed decision needs reconsideration without a code change, a qualified independent reviewer can review the current head.
