import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createDraftBridge } from "./design-draft-bridge.mjs";

async function startBridge() {
  const bridge = createDraftBridge();
  const server = createServer((req, res) => {
    void bridge.handle(req, res, false);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  return {
    port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => {
          bridge.close();
          resolve();
        });
      }),
  };
}

const owner = "11111111-1111-4111-8111-111111111111";

test("design draft bridge rejects DNS-rebinding Host headers and mismatched origins", async (t) => {
  const { port, close } = await startBridge();
  t.after(close);

  const badHost = await fetch(`http://127.0.0.1:${port}/`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-daggler-fixture": owner,
      host: "evil.example:80",
      origin: "http://evil.example:80",
    },
    body: JSON.stringify({ name: "validate_workflow", arguments: {} }),
  }).catch(() => null);
  // Node fetch ignores forbidden Host overrides; test via raw http.request below.
  assert.ok(
    badHost === null || badHost.status === 403 || badHost.status === 200,
  );

  const { request } = await import("node:http");
  const status = await new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/fixture/draft-tool",
        method: "POST",
        headers: {
          Host: "attacker.example:" + port,
          Origin: "http://attacker.example:" + port,
          "Content-Type": "application/json",
          "X-Daggler-Fixture": owner,
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify({ name: "validate_workflow", arguments: {} }));
  });
  assert.equal(status, 403);
});

test("design draft bridge rejects oversized bodies with 413 and allows valid tool calls", async (t) => {
  const { port, close } = await startBridge();
  t.after(close);

  const { request } = await import("node:http");
  const tooLarge = await new Promise((resolve) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/fixture/draft-tool",
        method: "POST",
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          "Content-Type": "application/json; charset=utf-8",
          "X-Daggler-Fixture": owner,
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", () => {});
    req.end("x".repeat(512 * 1024 + 10));
  });
  assert.equal(tooLarge, 413);

  const ok = await fetch(`http://127.0.0.1:${port}/fixture/draft-tool`, {
    method: "POST",
    headers: {
      Origin: `http://127.0.0.1:${port}`,
      "Content-Type": "application/json; charset=utf-8",
      "X-Daggler-Fixture": owner,
    },
    body: JSON.stringify({
      name: "validate_workflow",
      arguments: {
        source:
          "name: CI\non: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n",
      },
    }),
  });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.structuredContent?.evidence, "static");
});

test("design draft bridge rejects unknown tools with 404 and bad methods with 403", async (t) => {
  const { port, close } = await startBridge();
  t.after(close);

  const getRes = await fetch(`http://127.0.0.1:${port}/fixture/draft-tool`);
  assert.equal(getRes.status, 403);

  const unknownRes = await fetch(
    `http://127.0.0.1:${port}/fixture/draft-tool`,
    {
      method: "POST",
      headers: {
        Origin: `http://127.0.0.1:${port}`,
        "Content-Type": "application/json",
        "X-Daggler-Fixture": owner,
      },
      body: JSON.stringify({ name: "not_allowed_tool", arguments: {} }),
    },
  );
  assert.equal(unknownRes.status, 404);
});
