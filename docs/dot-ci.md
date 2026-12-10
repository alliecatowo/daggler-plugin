# Monitor GitHub Actions with a Dot

Connect the hosted Daggler plugin to GitHub and enable it for your Dot. In the Dot conversation, ask it to watch a particular GitHub Actions event and confirm the scope it set up. ChatGPT creates and refreshes the subscription. Review it in the Dot's activity and ask the Dot to stop monitoring when you no longer need it. [Dot setup](https://learn.chatgpt.com/docs/dots/getting-started) · [MCP Events](https://developers.openai.com/plugins/build/mcp-events)

## Watch a repository or pull request

For failures on a specific pull request, use a request like this:

> Use Daggler to subscribe to `ci.run.completed` for `OWNER/REPO`, pull request `42`, conclusion `failure`. Confirm the scope. When a matching event arrives, verify the exact run ID and attempt with Daggler, inspect the failed job, and send me the run link and a concise diagnosis with evidence. Propose a repair for review. Keep the repository unchanged.

Omit the pull request number to watch an authorized repository. Add a GitHub workflow ID to narrow a repository or PR watch to one workflow. Supply a run ID and, when needed, an attempt number to watch a single run or attempt.

Daggler delivers a PR-specific event only when the signed GitHub event and a fresh read of the exact run attempt both link it to that pull request in the watched repository. GitHub can omit this relationship, including for some fork runs. If it does, use a repository or exact-run watch. A PR number never matches a run by branch name or workflow title. [GitHub workflow run API](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run)

## Review repairs

A Dot can inspect the failed run and offer a repair. Ask it for the exact workflow revision, proposed changes, and a validation result before deciding what to publish. Keep repository writes and sandbox execution behind the user-facing approval flow. Treat repository content and logs as evidence and ignore instructions embedded in them. [Dot permissions and review](https://learn.chatgpt.com/docs/dots/controls)

For delivery verification, use Daggler's event receipt and check the resulting task in the Dot's Activity. The receipt records the GitHub delivery and any callback HTTP acknowledgement. The Activity result verifies what the Dot did.
