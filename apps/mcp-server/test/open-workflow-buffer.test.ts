import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/server.ts";

test("an open workflow patch targets one current editor revision and preserves its other bytes", async (t) => {
  const server = createMcpServer({ local: true });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "buffer-test", version: "1" });
  await client.connect(clientTransport);
  t.after(() => client.close());
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args });

  const { tools } = await client.listTools();
  const syncTool = tools.find(({ name }) => name === "sync_open_workflow");
  assert.deepEqual(syncTool?._meta?.ui, { visibility: ["app"] });
  assert.ok(tools.some(({ name }) => name === "edit_open_workflow"));

  const target = { editorId: randomUUID(), revision: 3 };
  const source = "name: Unsaved YAML\r\nconcurrncy:\r\n  group: demo\r\n";
  const replacement = source.replace("concurrncy", "concurrency");
  const edit = {
    ...target,
    before: "concurrncy:\n  group:",
    after: "concurrency:\n  group:",
  };
  assert.equal((await call("edit_open_workflow", edit)).isError, true);
  await call("sync_open_workflow", { ...target, source });
  const read = await call("inspect_open_workflow", target);
  assert.match(JSON.stringify(read.content), /Unsaved YAML.*concurrncy/);
  assert.equal(
    (await call("edit_open_workflow", { ...edit, editorId: randomUUID() }))
      .isError,
    true,
  );
  assert.equal(
    (await call("edit_open_workflow", { ...edit, revision: 2 })).isError,
    true,
  );
  assert.equal(
    (await call("edit_open_workflow", { ...edit, before: "x" })).isError,
    true,
  );
  const queued = await call("edit_open_workflow", edit);
  assert.match(JSON.stringify(queued.content), /Queued the edit/);
  assert.equal((await call("edit_open_workflow", edit)).isError, true);
  const delivered = await call("sync_open_workflow", { ...target, source });
  assert.deepEqual(delivered._meta, { replacement });
  assert.equal(
    (await call("sync_open_workflow", { ...target, source: replacement }))
      .isError,
    true,
  );
  const next = await call("sync_open_workflow", {
    ...target,
    revision: 4,
    source: replacement,
  });
  assert.equal(next._meta?.replacement, undefined);
  assert.equal((await call("edit_open_workflow", edit)).isError, true);
});
