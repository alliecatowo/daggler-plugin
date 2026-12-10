import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpServer } from "./server.ts";

const inspectPort = 6274;
const builtUi = new URL("../../chatgpt-ui/dist/index.html", import.meta.url);

interface HttpOptions {
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
  uiFile?: URL;
}

export function createHttpServer({
  allowedHosts = [],
  allowedOrigins = [],
  uiFile,
}: HttpOptions = {}) {
  const allowedLocalOrigins = new Set([
    `http://localhost:${inspectPort}`,
    `http://127.0.0.1:${inspectPort}`,
    ...allowedOrigins,
  ]);
  const acceptedHosts = new Set(allowedHosts);
  const server = createServer(async (request, response) => {
    const host = request.headers.host?.toLowerCase();
    const origin = request.headers.origin;
    const address = server.address();
    const port = typeof address === "object" ? address?.port : undefined;
    const localHost =
      host === `localhost:${port}` || host === `127.0.0.1:${port}`;

    if (
      !host ||
      (!localHost && !acceptedHosts.has(host)) ||
      (origin !== undefined && !allowedLocalOrigins.has(origin))
    ) {
      response.writeHead(403).end("Forbidden");
      return;
    }

    if (request.url === "/healthz" && request.method === "GET") {
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end('{"status":"ok"}');
      return;
    }

    if (request.url === "/" && request.method === "GET") {
      try {
        const html = await readFile(uiFile ?? builtUi, "utf8");
        response
          .writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
          })
          .end(html);
      } catch {
        response.writeHead(503).end("The workflow viewer is unavailable.");
      }
      return;
    }

    if (request.url !== "/mcp") {
      response.writeHead(404).end("Not Found");
      return;
    }

    const mcp = createMcpServer({ uiFile });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    response.once("close", () => {
      void mcp.close();
    });

    try {
      await mcp.connect(transport);
      await transport.handleRequest(request, response);
    } catch (error) {
      console.error("MCP request failed", error);
      if (!response.headersSent) {
        response.writeHead(500).end("Internal Server Error");
      } else {
        response.end();
      }
    }
  });

  return server;
}

function configList(value: string | undefined) {
  return value
    ?.split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

if (import.meta.main) {
  const publicUrl =
    process.env.DAGGLER_PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL;
  const endpoint = publicUrl ? new URL(publicUrl) : undefined;
  if (
    endpoint &&
    (endpoint.protocol !== "https:" ||
      endpoint.origin !== endpoint.href.slice(0, -1))
  ) {
    throw new Error("DAGGLER_PUBLIC_URL must be an HTTPS origin.");
  }
  const port = Number(
    process.env.PORT ?? process.env.DAGGLER_MCP_PORT ?? "8787",
  );
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("DAGGLER_MCP_PORT must be an integer from 1 to 65535.");
  }
  const server = createHttpServer({
    allowedHosts: [
      ...(endpoint ? [endpoint.host] : []),
      ...(configList(process.env.DAGGLER_MCP_ALLOWED_HOSTS) ?? []).map((host) =>
        host.toLowerCase(),
      ),
    ],
    allowedOrigins: configList(process.env.DAGGLER_MCP_ALLOWED_ORIGINS),
  });
  server.listen(port, endpoint ? "0.0.0.0" : "127.0.0.1", () => {
    console.log(
      `Daggler MCP listening at ${endpoint?.origin ?? `http://127.0.0.1:${port}`}/mcp`,
    );
  });
}
