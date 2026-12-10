import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, normalizePath, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

function reloadOnMcpChange(): Plugin {
  const mcpSource = normalizePath(
    fileURLToPath(new URL("../mcp-server/src/", import.meta.url)),
  );

  return {
    name: "daggler-mcp-dev-reload",
    apply: "serve",
    configureServer(server) {
      server.watcher.add(mcpSource);
    },
    handleHotUpdate({ file, server }) {
      if (!normalizePath(file).startsWith(mcpSource)) return;
      server.ws.send({ type: "full-reload", path: "*" });
      return [];
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile(), reloadOnMcpChange()],
  server: { port: Number(process.env.DAGGLER_DEV_PREVIEW_PORT ?? 5173) },
});
