# Daggler

Daggler brings GitHub Actions workflow inspection into ChatGPT and Codex. It shows real GitHub Actions run attempts and failed-job logs, opens workflow YAML at the run’s commit, and edits private or local workflow drafts with a source diff. It uses the official OpenAI Apps SDK UI components and MCP Extensions with the standard MCP Apps bridge.

## Get Daggler in ChatGPT

We submitted **Daggler 0.1.5** for marketplace review. Approval is pending. Our target for public availability is **December 25, 2026**, subject to review.

[Watch the 90-second demo](https://alliecatowo.github.io/daggler/plugin/#demo) or [try the interactive example](https://alliecatowo.github.io/daggler/plugin/#walkthrough) without connecting GitHub.

Once Daggler appears in your [ChatGPT plugin directory](https://chatgpt.com/plugins), follow these steps.

1. Open **Plugins** in the ChatGPT sidebar, search for **Daggler**, and select it.
2. Review the included apps and select **Install plugin** if shown.
3. If prompted, select **Connect**, sign in with the GitHub account that has access to your repository, and review the requested permissions before authorizing.
4. In a chat, mention **@Daggler**, paste a GitHub Actions run link, and ask “Which step failed in this attempt?”

Availability depends on your plan, region, and workspace settings. See [OpenAI’s plugin guide](https://help.openai.com/en/articles/20001256-plugins-in-chatgpt) for setup details.

## Start developing

[Canonical build spec](https://chatgpt.com/space/page_a08cfe443c288191b93e94d41ded47eb) · [Deployment and verification](docs/deployment.md) · [Platform capability inventory](docs/platform-capabilities.md) · [Dot and CI watches](docs/dot-ci.md) · [OpenAI plugin build guide](https://developers.openai.com/plugins/build/plugins)

Install [mise](https://mise.jdx.dev/getting-started.html), then run:

```sh
git clone https://github.com/alliecatowo/daggler-plugin.git
cd daggler-plugin
mise trust
mise run bootstrap
mise run dev
```

Open the standalone graph at [127.0.0.1:5173](http://127.0.0.1:5173). The MCP server listens at `http://127.0.0.1:8787/mcp` and exposes `/healthz`. No API key or GitHub credentials are required. The browser preview supports opening a local workflow with **Open YAML**. While `mise run dev` is running, the preview updates on UI edits and reloads when shared workflow packages or MCP server code change. The MCP server’s browser root at [127.0.0.1:8787](http://127.0.0.1:8787/) also opens the live preview. Reopen the embedded widget in the MCP host to load the latest rebuilt HTML.

| Task                                   | Use                                                     |
| -------------------------------------- | ------------------------------------------------------- |
| `mise run dev:ui`                      | Work on the graph and inspector in the browser          |
| `mise run dev:mcp`                     | Run MCP over Streamable HTTP                            |
| `mise run typecheck` / `mise run test` | Check types or run tests                                |
| `mise run format`                      | Format source                                           |
| `mise run check`                       | Build, typecheck, test and smoke the packaged plugin    |
| `mise run ci`                          | Run all pull request checks with Chromium installed     |
| `mise run plugin:pack`                 | Build the local plugin directory and `dist/daggler.zip` |

In Codex Desktop, choose **Worktree** and select the **Daggler** local environment to run bootstrap during setup. Its **Run**, **Check**, and **Browser smoke** actions use the same mise tasks.

For the reviewed PR build, open its successful CI run and download **daggler-local-plugin** from Artifacts. Extract the outer download, then extract the included `daggler.zip` into this checkout’s `dist` directory so `dist/daggler/.codex-plugin/plugin.json` exists. The Codex marketplace in this checkout points to that directory. The hosted Work plugin connects to its separately deployed HTTPS server.

The packing task uses Node 24 and the system `zip` command. To reproduce the credential-free widget smoke check from GitHub Actions, run `mise run browser:install` once, then `mise run ci` for every CI check or `mise run browser:smoke` for the widget alone.

## Try the product design

Run `mise run design:preview` to open the design gallery at the printed loopback URL. The working demo loads the built widget with in-memory workflow files, attempt history, commit checks, step logs and sandbox approval fixtures. Open **Workspace** to use the production field controls on one workflow and **Component library** for the same controls across desktop, touch, light and dark. In **Pull request runs**, inspect an attempt, open its step log and historical YAML, create a private draft, edit its matrix and review the revision diff. The preview supplies GitHub fixtures and uses the production SQLite draft store. `mise run design:smoke` exercises those flows in Chromium.

## Work with local workflow files

Open **Lint** in the workspace toolbar to see live errors, warnings, and advisory information. Select a finding to reveal its YAML. Built-in findings, including action input and caching advisories, are also available to the agent through `validate_workflow`. The packaged stdio plugin additionally checks the unsaved buffer automatically with the pinned `actionlint` binary. The host file entrypoint supports `.yml` and `.yaml`. In a host that opens the file with Daggler, **Save file** writes against the original version. The exact installed Codex file-tree route is tracked in [#36](https://github.com/alliecatowo/daggler-plugin/issues/36).

Select a graph job to share the job ID and workflow location with a connected composer. Daggler shares a checkout-relative path when it can verify the file inside the paired checkout. Otherwise it shares the filename. **Ask about this job** places the same context in an editable follow-up on supported hosts. Manually highlighting a portion of YAML shares the selected text and a matching diagnostic, with an **Ask about selection** follow-up. If the assistant cannot access the checkout, open a Codex Local chat rooted there and mention the workflow path and job ID explicitly.

For a paired local checkout, set `DAGGLER_LOCAL_WORKSPACE` to its absolute path in the local stdio server environment. Start that server with `act` 0.2.99 on its executable path and Docker running. Pull the runner image once with `docker pull node:24-bookworm-slim`, or provide a preloaded image in `DAGGLER_ACT_IMAGE`. **Create file** writes new workflows exclusively under the paired checkout’s `.github/workflows` directory. **Run locally** reviews the selected file, source digest, Git commit, event, jobs and image before executing a supported Ubuntu workflow. Review the actual output in the widget. The paired runner keeps the latest two results in memory until the local server stops. When starting another run in the same panel, expand **Previous local run** to review its outcome, workflow digest and output. `mise run local:smoke` exercises the packaged plugin against a disposable checkout and Docker.

### Draft a workflow from chat

In hosted Work, ask Daggler to create a **private workflow draft** with a target file. Ask for a blank workflow, the Node.js checks template, or describe the behavior to generate YAML.

> Draft `.github/workflows/compatibility.yml` for pull requests into `main`. Run `npm ci` and `npm test` on Node 22 and 24, then run `npm run build` after both pass. Open the YAML for review.

Daggler returns the exact private draft. Use **Open draft** if the result appears inline. In the workspace, **Edit in ChatGPT** puts its draft ID, workflow path, and revision in the composer so you can add your instruction. Use the Ask action on a job, step, or highlighted YAML range to include that selection. On hosts without editable prefill, copy the prompt shown in Daggler. Use **Diff** to review the updated revision after chat edits.

Use **New workflow** for a guided starter. In a paired local checkout, `open_workflow_builder` prepares an editable local workflow and **Create file** saves under `.github/workflows`. The **YAML** view’s file actions also offer **Download YAML** on supported hosts and **Copy YAML**.

The [extension audit](docs/extension-audit-61.md) records fixture checks and the remaining installed-host verification.

## Open the local development plugin in Codex

Run `mise run plugin:pack` and open this repository as a project in Codex. The repo marketplace lists **Daggler Development → Daggler**. Install it and start a new conversation with “Open Daggler.” The stdio server is bundled with the plugin and does not require the HTTP dev server. The desktop app needs Node 24 on its executable path for a stdio install. Rebuild and refresh or reinstall the plugin after changes so the host loads the new files. If the repo catalog does not appear, register it explicitly from the checkout with `codex plugin marketplace add .`, then reopen the desktop Plugins Directory.

### Refresh the existing local install

After updating a bootstrapped source checkout, run:

```sh
mise run plugin:refresh -- --dry-run
mise run plugin:refresh
```

Both commands build and smoke-test the package before checking the registered source. The dry run prints the selected source without changing it. Refresh targets the existing enabled `daggler@daggler-dev` in the configured local marketplace and updates its `dist/daggler` distribution, even when you run it from a separate development worktree. It preserves the configured MCP environment, including `DAGGLER_LOCAL_WORKSPACE`, then reinstalls the same plugin ID with the Codex CLI and checks that the installed files match the new package. The configured marketplace and the installed session remain separate from the hosted Work plugin.

Start a new Codex session or reopen the desktop app to load the updated files. If refresh fails after replacing the package, the command restores the previous source and attempts to restore the previously installed copy. If recovery fails, it prints the path holding the recovery files.

To test the HTTP endpoint independently before using a host, run:

```sh
mise exec -- pnpm dlx @modelcontextprotocol/inspector@2.18.0
```

Choose **Streamable HTTP**, connect to `http://127.0.0.1:8787/mcp`, and call `open_github_actions_workflow_home`. Use `validate_workflow` for YAML supplied explicitly to the tool. Remote ChatGPT requires an accessible HTTPS deployment. A loopback URL is for local development.

## Inspect a local workflow

When a host opens YAML in its regular file viewer, start the Daggler browser preview with `mise run dev:ui`. Open the filename menu, choose **Open local file…**, and select the file to use the workflow editor and its line diagnostics. After editing, review **Diff** and use **YAML** to view the updated source.

For terminal-only inspection, run either command from a bootstrapped Daggler checkout. Use an absolute path for a workflow in a different checkout.

```sh
mise run validate -- .github/workflows/ci.yml
mise run validate -- - < .github/workflows/ci.yml
```

The command runs the same static inspection as the Daggler editor and prints line and column numbers where available. It reads locally without sending YAML to a host or changing the file. Exit status is `0` for a workflow with no errors, `1` for validation errors or unsupported YAML, and `2` for usage or input errors.

## Collaborate

Follow [AGENTS.md](AGENTS.md) for issue state, worktree ownership, and verification before handoff.

- `apps/chatgpt-ui` owns the graph, inspector and native host bridge.
- `apps/mcp-server` owns tool registration and MCP transports.
- `packages/workflow` owns shared static inspection and the example. It is a new implementation. The original Daggler informed the job dependency model and mise task layout.
- `plugin.json`, `mcp.json` and `skills/setup` define local plugin packaging and onboarding.

The hosted path supports GitHub App user OAuth and signed CI events. The local package supports creating and opening local YAML without a GitHub account. Workflow changes remain drafts until a user saves through a compatible file host or copies the YAML. GitHub Actions results are tracked separately from static validation. Rerun and manual-dispatch controls require an Actions-write GitHub App installation, repository push access and an MCP client that requests `ci:run`; each action has a separate review and confirmation. The deployed app remains read-only unless its owner explicitly approves that permission.

## License

Original Daggler code is source-available under the [PolyForm Small Business License 1.0.0](LICENSE). Third-party components retain their respective licenses and notices.
