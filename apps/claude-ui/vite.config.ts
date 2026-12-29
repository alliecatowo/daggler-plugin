import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, normalizePath, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

function reloadOnWorkspaceChange(): Plugin {
  const sourceDirectories = [
    "../mcp-server/src/",
    "../../packages/workflow/src/",
    "../../packages/ci-contracts/src/",
  ].map((path) => normalizePath(fileURLToPath(new URL(path, import.meta.url))));

  return {
    name: "daggler-claude-workspace-dev-reload",
    apply: "serve",
    configureServer(server) {
      server.watcher.add(sourceDirectories);
    },
    handleHotUpdate({ file, server }) {
      const changedFile = normalizePath(file);
      if (
        !sourceDirectories.some((directory) =>
          changedFile.startsWith(directory),
        )
      )
        return;
      server.ws.send({ type: "full-reload", path: "*" });
      return [];
    },
  };
}

export default defineConfig({
  plugins: [react(), viteSingleFile(), reloadOnWorkspaceChange()],
  server: { port: Number(process.env.DAGGLER_CLAUDE_PREVIEW_PORT ?? 5174) },
});
