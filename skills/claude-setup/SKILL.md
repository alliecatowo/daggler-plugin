---
name: daggler-claude-setup
description: Set up and use Daggler's native Claude MCP Apps extension in Claude Desktop (.mcpb) or Claude Code.
---

# Daggler for Claude

Daggler exposes GitHub Actions workflow inspection, static security linting (POL001–POL010, AGENT001–AGENT003, Pwn Request detection), event simulation, and interactive YAML editing via standard MCP Apps (`@modelcontextprotocol/ext-apps`).

## Claude Desktop (`.mcpb`)

1. Build the bundle:
   ```sh
   mise run claude:pack
   ```
2. Open `dist/daggler-claude.mcpb` in Claude Desktop to install it.
3. Optionally configure a local repository path and Docker `act` image in the extension settings.

## Claude Code plugin

Add the repository directory as a local plugin source using `.claude-plugin/plugin.json`. The plugin starts `apps/mcp-server/dist/claude-stdio.js` over stdio with `platform: "claude"`.

## Available views

- **Graph**: Interactive job dependency DAG with cycle-checked connections and job inspector.
- **Blocks**: Accessible outline of jobs and steps.
- **YAML**: CodeMirror 6 editor with live diagnostics, one-click repairs, undoable chat edits, and selection context synced to Claude.
- **Fields**: Typed schema-guided workflow field editor.
- **Simulate**: Trigger and job eligibility preview without running GitHub Actions.
- **Diff**: Unified diff review with draft acceptance/discard controls.
- **Local run**: Optional reviewed execution using Docker and `act`.
