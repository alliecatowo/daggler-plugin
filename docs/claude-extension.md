# Daggler for Claude

Daggler ships a dedicated **Claude MCP Apps extension** built purely on the standard MCP Apps SDK (`@modelcontextprotocol/ext-apps` `1.7.5` + `@modelcontextprotocol/sdk`). It has **zero** dependency on any OpenAI SDK, `window.openai`, or `openai/*` protocol metadata.

## What's included

- **UI bundle** (`apps/claude-ui`, `@daggler/claude-ui`): single-file HTML bundle themed with standard MCP Apps host CSS variables (`--color-background-*`, `--color-text-*`, `--color-border-*`, `--color-ring-*`, `--font-sans`, `--font-mono`) and warm Claude light/dark fallbacks.
  - **Graph**: interactive `@xyflow/react` dependency DAG with cycle-checked connections and job inspector.
  - **Blocks**: accessible job/step outline.
  - **YAML**: CodeMirror 6 editor with `@codemirror/lang-yaml`, indentation markers, live POL001–POL010 & AGENT001–AGENT003 diagnostics, `actionlint` integration, one-click repairs, undoable chat edits, and selection context via `ui/update-model-context`.
  - **Fields**: schema-guided workflow field editor backed by `@daggler/workflow`.
  - **Simulate**: trigger & job eligibility preview without executing GitHub Actions.
  - **Diff**: unified diff review with draft acceptance/discard controls.
  - **Local run**: optional reviewed Docker/`act` execution panel.
  - **GitHub views**: repositories, workflows, runs, attempt details, job logs, commit checks, and approval panels.
- **MCP server entrypoint** (`apps/mcp-server/src/claude-stdio.ts`): starts `createMcpServer({ local: true, platform: "claude" })` serving `ui://daggler/claude/workflow.html` (`text/html;profile=mcp-app`). The HTTP server also exposes `/claude/mcp` and `GET /claude`.
- **Desktop Extension (`.mcpb`)**: `claude/manifest.json` packaged into `dist/daggler-claude.mcpb` by `scripts/pack-claude-extension.mjs`.
- **Claude Code plugin**: `.claude-plugin/plugin.json` and `.claude-plugin/mcp.json`, plus `skills/claude-setup/SKILL.md`.

## Local development

```sh
mise run dev:claude-ui       # Standalone browser preview on http://127.0.0.1:5174
mise run claude:pack         # Build dist/daggler-claude.mcpb
mise run claude:smoke        # Validate manifest, .mcpb archive, stdio server, and zero OpenAI refs
mise run claude:browser-smoke # Exercise the UI in Chromium against a simulated MCP Apps host
```

## Installing in Claude Desktop (`.mcpb`)

1. Run `mise run claude:pack` to produce `dist/daggler-claude.mcpb`.
2. Open `dist/daggler-claude.mcpb` in Claude Desktop.
3. Optionally configure `workspace_path` and `act_image` in the extension settings to enable local workflow browsing and reviewed `act` runs.

## Installing in Claude Code

Build the workspace with `mise run build`, then point Claude Code at this repository directory (containing `.claude-plugin/plugin.json`).

## Verification scope

Automated checks (`mise run claude:smoke` and `mise run claude:browser-smoke`) verify the `.mcpb` archive, stdio MCP server contract, pure MCP Apps RPCs (`ui/initialize`, `ui/notifications/initialized`, `ui/notifications/tool-result`, `ui/notifications/host-context-changed`, `ui/message`, `ui/update-model-context`), and zero OpenAI/ChatGPT references. Live verification inside an installed Claude Desktop or Claude Code host remains a separate manual QA gate.
