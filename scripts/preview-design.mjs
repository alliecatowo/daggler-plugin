import { createServer } from "node:http";
import { readFile, realpath } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createDraftBridge } from "./design-draft-bridge.mjs";

const dir = fileURLToPath(new URL("../docs/design/", import.meta.url));
const widgetPath = fileURLToPath(
  new URL("../apps/chatgpt-ui/dist/index.html", import.meta.url),
);
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".webm": "video/webm",
  ".svg": "image/svg+xml; charset=utf-8",
};

function parseDesignPort(raw) {
  if (raw === undefined || raw === "") return 0;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(
      "DAGGLER_DESIGN_PORT must be an integer between 0 and 65535.",
    );
  }
  return port;
}

export function createDesignServer() {
  const drafts = createDraftBridge();
  const server = createServer(async (req, res) => {
    try {
      const localPort = req.socket.localPort;
      const host = req.headers.host;
      if (
        localPort !== undefined &&
        (typeof host !== "string" ||
          (host !== `127.0.0.1:${localPort}` && host !== `[::1]:${localPort}`))
      ) {
        res.writeHead(403).end();
        return;
      }

      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = decodeURIComponent(url.pathname);
      const local = url.searchParams.get("transport") === "stdio";
      if (path === "/fixture/draft-tool")
        return await drafts.handle(req, res, local);

      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { allow: "GET, HEAD" }).end();
        return;
      }

      const isWidget = path === "/widget";
      const realDir = await realpath(resolve(dir));
      const candidate = isWidget
        ? widgetPath
        : resolve(dir, "." + path + (path.endsWith("/") ? "index.html" : ""));
      const resolvedFile = await realpath(candidate);
      if (!isWidget && !resolvedFile.startsWith(realDir + sep)) {
        res.writeHead(404).end();
        return;
      }
      const body =
        isWidget && local
          ? await drafts.readLocalWidget()
          : await readFile(resolvedFile);
      res.writeHead(200, {
        "content-type":
          mime[extname(resolvedFile)] ?? "application/octet-stream",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "frame-ancestors 'self'",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.once("close", drafts.close);
  return server;
}

if (import.meta.main) {
  const port = parseDesignPort(process.env.DAGGLER_DESIGN_PORT);
  const server = createDesignServer();
  const stop = () => {
    server.closeAllConnections?.();
    server.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  server.listen(port, "127.0.0.1", () =>
    console.log(
      "Daggler design preview http://127.0.0.1:" + server.address().port + "/",
    ),
  );
}
