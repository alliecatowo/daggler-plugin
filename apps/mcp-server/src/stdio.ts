import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createMcpServer } from "./server.ts";

await createMcpServer({ local: true }).connect(new StdioServerTransport());
