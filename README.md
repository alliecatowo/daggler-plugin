# Daggler

Daggler brings GitHub Actions workflow inspection into ChatGPT and Codex. It shows real GitHub Actions run attempts and failed-job logs, opens workflow YAML at the run’s commit, and edits private or local workflow drafts with a source diff. It uses the official OpenAI Apps SDK UI components and MCP Extensions with the standard MCP Apps bridge.

[Canonical build spec](https://chatgpt.com/space/page_a08cfe443c288191b93e94d41ded47eb) · [Deployment and verification](docs/deployment.md) · [Platform capability inventory](docs/platform-capabilities.md) · [Dot and CI watches](docs/dot-ci.md) · [OpenAI plugin build guide](https://developers.openai.com/plugins/build/plugins)

## Start developing

Install [mise](https://mise.jdx.dev/getting-started.html), then run:

```sh
git clone https://github.com/alliecatowo/daggler-plugin.git
cd daggler-plugin
mise trust
mise run bootstrap
mise run dev
```

Open the standalone graph at [127.0.0.1:5173](http://127.0.0.1:5173). The MCP server listens at `http://127.0.0.1:8787/mcp` and exposes `/healthz`. No API key or GitHub credentials are required. The browser preview uses the same labeled example as the MCP tool. While `mise run dev` is running, the preview updates on UI edits and reloads when shared workflow packages or MCP server code change. The MCP server’s browser root at [127.0.0.1:8787](http://127.0.0.1:8787/) also opens the live preview. Reopen the embedded widget in the MCP host to load the latest rebuilt HTML.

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

The packing task uses Node 24 and the system `zip` command. To reproduce the credential-free widget smoke check from GitHub Actions, run `mise run browser:install` once, then `mise run ci` for every CI check or `mise run browser:smoke` for the widget alone.

## Open the plugin

Run `mise run plugin:pack` and open this repository as a project in Codex. The repo marketplace lists **Daggler Development → Daggler**. Install it and start a new conversation with “Open the example workflow in Daggler.” The stdio server is bundled with the plugin and does not require the HTTP dev server. The desktop app needs Node 24 on its executable path for a stdio install. Rebuild and refresh or reinstall the plugin after changes so the host loads the new files. If the repo catalog does not appear, register it explicitly from the checkout with `codex plugin marketplace add .`, then reopen the desktop Plugins Directory.

To test the HTTP endpoint independently before using a host, run:

```sh
mise exec -- pnpm dlx @modelcontextprotocol/inspector@2.18.0
```

Choose **Streamable HTTP**, connect to `http://127.0.0.1:8787/mcp`, and call `open_example_workflow`. Use `validate_workflow` for YAML supplied explicitly to the tool. Remote ChatGPT requires an accessible HTTPS deployment. A loopback URL is for local development.

## Inspect a local workflow

When a host opens YAML in its regular file viewer, start the Daggler browser preview with `mise run dev:ui`. Choose **Open YAML** and select the file to use the workflow editor and its line diagnostics. After editing, review **Diff** and select **Copy YAML** to use the updated source.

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

The hosted path supports GitHub App user OAuth and signed CI events. The local package supports examples and local YAML without a GitHub account. Workflow changes remain drafts until a user saves through a compatible file host or copies the YAML. GitHub Actions results are tracked separately from static validation.
