import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.ts";

function resolveClaudeUiFile(): URL | undefined {
  if (process.env.DAGGLER_CLAUDE_UI_FILE) {
    return pathToFileURL(process.env.DAGGLER_CLAUDE_UI_FILE);
  }
  const bundled = new URL("../ui/index.html", import.meta.url);
  if (existsSync(bundled)) {
    return bundled;
  }
  return undefined;
}

const server = createMcpServer({
  local: true,
  platform: "claude",
  uiFile: resolveClaudeUiFile(),
});
const transport = new StdioServerTransport();

let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  void server.close().finally(() => process.exit(0));
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
transport.onclose = () => {
  if (!closing) {
    closing = true;
    void server.close();
  }
};

await server.connect(transport);
