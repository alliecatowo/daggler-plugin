# Deploy and verify Daggler

The current staging origin is `https://daggler-mcp.onrender.com`. The hosted MCP endpoint is `/mcp` and its health endpoint is `/healthz`. The local plugin still uses its bundled stdio server.

## Hosted MCP

Use a Render Node web service with the repository root as the build directory, Node matching `mise.toml`, build command `pnpm install --frozen-lockfile && pnpm -r build`, and start command `pnpm --filter @daggler/mcp-server start`. Set the health check path to `/healthz`. The hosted server uses Render's assigned `PORT`.

The Render build installs actionlint from the pinned GitHub release, verifies the archive against the Linux checksum and checks the executable version before packaging it. After the deploy, verify the commit at `/healthz` and confirm the workspace reports actionlint available. Run a synthetic YAML sample through `lint_workflow_actionlint` and check the returned line and column.

| Variable                        | Value                                                                                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `DAGGLER_PUBLIC_URL`            | Exact HTTPS origin used by the MCP host. Render's `RENDER_EXTERNAL_URL` supplies the default.                                                |
| `DAGGLER_GITHUB_CLIENT_ID`      | Client ID of the Daggler GitHub App.                                                                                                         |
| `DAGGLER_GITHUB_CLIENT_SECRET`  | GitHub App client secret, stored as a Render secret environment variable.                                                                    |
| `DAGGLER_AUTH_DB`               | Server-only SQLite path. With a disk mounted at `/var/data`, use `/var/data/daggler.sqlite`.                                                 |
| `DAGGLER_GITHUB_WEBHOOK_SECRET` | GitHub App webhook signature secret. Set it to enable GitHub ingress and MCP Events.                                                         |
| `DAGGLER_AUTH_KEY`              | A stable 32-byte base64url encryption key, stored as a separate Render secret. Keep this key paired with the database for recovery.          |
| `DAGGLER_OAUTH_REDIRECT_URIS`   | Optional comma-separated exact OAuth client callback URLs. ChatGPT's stable callback is already allowed.                                     |
| `DAGGLER_EVENT_CALLBACK_HOSTS`  | Optional comma-separated exact HTTPS callback hostnames. The defaults include OpenAI’s native event receiver at `connectors.api.openai.com`. |

After CI passes, compare the `commit` from `/healthz` with the reviewed GitHub commit. This value comes from Render's `RENDER_GIT_COMMIT`. A healthy service can still be running a previous build.

For public MCP submission, set `DAGGLER_OPENAI_APPS_CHALLENGE` to the exact text from the Platform portal and deploy it on the selected MCP origin. The service returns that text at `/.well-known/openai-apps-challenge`. Verify the domain in Platform before scanning the released tools.

For the anonymous preview, configure the origin and leave all four OAuth credential and storage variables unset. Enable them together when the GitHub App is ready.

### GitHub App

Run the [manifest registration helper](../scripts/register-github-app.mjs) and use the displayed loopback URL to review the private, read-only app in GitHub. The helper saves credentials to a local mode-0600 file. Install the app on a selected test repository before verifying authenticated tools. The app OAuth callback is `/oauth/github/callback` on the deployed origin, and the GitHub webhook destination is `/webhooks/github`. [GitHub App manifest guide](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)

The helper defaults to Actions read. To create a separate app that can request repository run actions, pass `--actions-write`; GitHub shows the permission change for the owner to review. Updating an existing app’s permission also requires its owner to approve the change in GitHub. This does not change the currently deployed Daggler app.

```sh
mise exec -- node scripts/register-github-app.mjs https://daggler-mcp.onrender.com
```

### Persistent state

Render Free loses local SQLite state on redeploy, restart, and idle spin-down. The current implementation fits a paid web service with a small disk mounted at `/var/data`. Keep the SQLite database and its WAL files together under that mount. The disk is available at runtime. One disk-backed instance serves the deployment, with a short interruption during replacement deploys. Use SQLite-consistent backups and keep the encryption key separately. Scaling to multiple instances or requiring uninterrupted rollouts calls for migrating the stores to a managed shared database. [Render Free limits](https://render.com/docs/free) · [Render persistent disks](https://render.com/docs/disks)

## Verify and package

For an anonymous-only staging deployment, the preview check calls the HTTPS health route and verifies the workspace tool, static validator, and MCP Apps HTML. Use an origin where the GitHub OAuth tools are disabled.

```sh
mise exec -- node scripts/verify-remote-plugin.mjs --anonymous https://daggler-mcp.onrender.com
mise exec -- node scripts/pack-remote-plugin.mjs --anonymous https://daggler-mcp.onrender.com
```

After configuring OAuth, run the complete check and generate the remote release package:

```sh
mise exec -- node scripts/verify-remote-plugin.mjs https://daggler-mcp.onrender.com
mise exec -- node scripts/pack-remote-plugin.mjs https://daggler-mcp.onrender.com
```

The complete check verifies the resource URL, issuer, registered endpoint declarations, S256, scope, and the sign-in challenge returned by an anonymous `list_repositories` call. The pack command runs the same checks and derives its mixed-auth/DCR configuration from live discovery. These checks require no credentials and do not register clients or create GitHub resources.

For a deployment with MCP Events enabled, add `--events` to verify public CI event discovery, scoped completion filters, and HTTP OAuth challenges on subscribe and unsubscribe:

```sh
mise run verify:staging
```

Use a real signed delivery and the resulting Work or Dot activity to verify execution. The transport check needs no linked GitHub account.

The remote release archive is `dist/daggler-remote.zip`. The anonymous preview archive is `dist/daggler-remote-anonymous.zip`. The local stdio archive remains `dist/daggler.zip`. The hosted archives include the manifests and onboarding skill, while the implementation remains on the remote MCP server. The namespaced auth declaration follows OpenAI's current fixed-URL package documentation. The generic Agent Plugins 1.0.0 MCP JSON Schema does not yet list this namespaced extension. [OpenAI authentication configuration for remote packages](https://developers.openai.com/plugins/build/plugins#configure-mcp-authentication)

## Verify in ChatGPT

In the ChatGPT Plugins panel, add the deployed `/mcp` endpoint as a custom MCP server and configure OAuth using dynamic client registration. Use the exact OAuth client callback shown by the connection dashboard. Install the plugin and confirm Daggler opens before sign-in. Then request the connected GitHub profile and repository list. Complete the GitHub OAuth flow in that browser and verify the list uses the expected installation. Open a run for an installed test repository and compare its run ID, jobs and conclusion with GitHub. Review the widget and native file entrypoints in the actual host during this pass. [Connect and test an OpenAI plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt)

## Verify a real GitHub account independently of ChatGPT

Set `DAGGLER_OAUTH_REDIRECT_URIS` to include the exact callback `http://127.0.0.1:8789/callback` on a test deployment. Use the known failed sandbox run or a replacement from the same controlled workflow.

```sh
mise exec -- node scripts/verify-github-account.mjs \
  https://daggler-mcp.onrender.com/mcp \
  alliecatowo/daggler-ci-sandbox 48622466540
```

Open the printed loopback URL and finish GitHub sign-in. The verifier reports the run, job, and source SHA, and creates a private draft of that exact attempt to exercise revisioned editing. Credentials stay in memory. Remove the loopback callback from a deployment that no longer needs this check.

## Optional sandbox run approvals

`DAGGLER_SANDBOX_RUN_ACTIONS` supplies an additional exact sandbox policy; leaving it unset no longer disables all repository run actions. Rerun and manual-dispatch controls are available only when the installed GitHub App has Actions write permission, the linked account can push to that repository, and the MCP client requests the separate `ci:run` scope. Each action still requires review of its exact repository, workflow, ref, commit and inputs, followed by a separate confirmation. The deployed Daggler app remains Actions read-only for this release.

```json
[
  {
    "owner": "alliecatowo",
    "repo": "daggler-ci-sandbox",
    "repositoryId": 1491711639,
    "workflowId": 448809106,
    "ref": "main",
    "headSha": "31487c72ac415cbc61d0fb809789dc927c4005df",
    "rerun": true,
    "dispatch": { "inputs": { "outcome": ["pass", "fail"] } }
  }
]
```

`prepare_run_action` shows the exact target. The native approval card is the only surface that can submit that approval. Refreshing the reviewed commit requires updating the allowlist and linking again for run access. Check the provider receipt before interpreting the result. A provider acknowledgement establishes that GitHub accepted a request. Inspect the resulting run to verify its commit and conclusion.

## Optional sandbox publication

Leave `DAGGLER_SANDBOX_PUBLISH` unset to keep publication disabled. The policy accepts one exact private sandbox repository and workflow. The server checks all workflow files in the pinned tree and preserves the edited workflow’s triggers. It accepts manual dispatch and push filters that use only literal branch names excluding the generated publication branch. Review external automation for GitHub branch-creation events before enabling. The linked account and GitHub App installation need write access to Contents and Workflows. The MCP connection must separately consent to `ci:publish`.

```json
{
  "owner": "alliecatowo",
  "repo": "daggler-ci-sandbox",
  "repositoryId": 1491711639,
  "baseBranch": "main",
  "baseSha": "31487c72ac415cbc61d0fb809789dc927c4005df",
  "path": ".github/workflows/ci.yml"
}
```

Ask Daggler to review publication from the edited private draft. The native card binds the diff, draft revision, base commit, and generated branch to one approval. The server creates a new branch at the resulting commit and records the receipt. If GitHub does not confirm it, check the exact branch before preparing another publication. Keep workflow execution separately approved.
