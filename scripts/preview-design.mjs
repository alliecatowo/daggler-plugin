import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createDraftBridge } from "./design-draft-bridge.mjs";
const dir = fileURLToPath(new URL("../docs/design/", import.meta.url));
const widget = new URL("../apps/chatgpt-ui/dist/index.html", import.meta.url);
const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".webm": "video/webm",
  ".svg": "image/svg+xml",
};
export function createDesignServer() {
  const drafts = createDraftBridge();
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const path = decodeURIComponent(url.pathname);
      const local = url.searchParams.get("transport") === "stdio";
      if (path === "/fixture/draft-tool")
        return await drafts.handle(req, res, local);
      const file =
        path === "/widget"
          ? fileURLToPath(widget)
          : resolve(dir, "." + path + (path.endsWith("/") ? "index.html" : ""));
      if (
        file !== fileURLToPath(widget) &&
        !file.startsWith(resolve(dir) + sep)
      ) {
        res.writeHead(404).end();
        return;
      }
      const body =
        path === "/widget" && local
          ? await drafts.readLocalWidget()
          : await readFile(file);
      res
        .writeHead(200, {
          "content-type": mime[extname(file)] ?? "application/octet-stream",
          "cache-control": "no-store",
        })
        .end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.once("close", drafts.close);
  return server;
}
if (import.meta.main) {
  const server = createDesignServer();
  server.listen(Number(process.env.DAGGLER_DESIGN_PORT ?? 0), "127.0.0.1", () =>
    console.log(
      "Daggler design preview http://127.0.0.1:" + server.address().port + "/",
    ),
  );
}
