import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.ts";

const server = createMcpServer({ local: true, platform: "claude" });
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
