import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerOpenWorkflowBuffer } from "../src/local/open-workflow-buffer.ts";

async function setup() {
  const server = new McpServer({ name: "buffer-test", version: "1.0.0" });
  registerOpenWorkflowBuffer(server);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "buffer-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

test("open workflow buffer syncs, inspects, queues one unique edit, and rejects stale revisions", async (t) => {
  const { client, close } = await setup();
  t.after(close);

  const editorId = randomUUID();
  const source =
    "name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n";

  const synced = await client.callTool({
    name: "sync_open_workflow",
    arguments: { editorId, revision: 1, source },
  });
  assert.equal(synced.isError, undefined);
  assert.equal(synced._meta?.replacement, undefined);

  // Reject conflicting content at the same revision.
  const conflict = await client.callTool({
    name: "sync_open_workflow",
    arguments: { editorId, revision: 1, source: source + "# changed\n" },
  });
  assert.equal(conflict.isError, true);

  // Reject older revision.
  const older = await client.callTool({
    name: "sync_open_workflow",
    arguments: { editorId, revision: 0, source },
  });
  assert.equal(older.isError, true);

  const inspected = await client.callTool({
    name: "inspect_open_workflow",
    arguments: { editorId, revision: 1, startLine: 1 },
  });
  assert.equal(inspected.isError, undefined);
  assert.match(
    String((inspected.content as { text: string }[])[0]?.text),
    /npm test/,
  );

  // Non-unique match fails.
  const nonUnique = await client.callTool({
    name: "edit_open_workflow",
    arguments: { editorId, revision: 1, before: "test", after: "check" },
  });
  assert.equal(nonUnique.isError, true);

  // Unique match queues replacement.
  const edited = await client.callTool({
    name: "edit_open_workflow",
    arguments: {
      editorId,
      revision: 1,
      before: "npm test",
      after: "pnpm test",
    },
  });
  assert.equal(edited.isError, undefined);

  // Second queued edit on same revision fails until editor updates.
  const second = await client.callTool({
    name: "edit_open_workflow",
    arguments: {
      editorId,
      revision: 1,
      before: "ubuntu-latest",
      after: "ubuntu-24.04",
    },
  });
  assert.equal(second.isError, true);

  // Next sync at same revision returns the queued replacement.
  const polled = await client.callTool({
    name: "sync_open_workflow",
    arguments: { editorId, revision: 1, source },
  });
  assert.equal(polled.isError, undefined);
  assert.equal(
    polled._meta?.replacement,
    source.replace("npm test", "pnpm test"),
  );

  // Advancing revision clears the pending replacement.
  const nextSource = source.replace("npm test", "pnpm test");
  const advanced = await client.callTool({
    name: "sync_open_workflow",
    arguments: { editorId, revision: 2, source: nextSource },
  });
  assert.equal(advanced.isError, undefined);
  assert.equal(advanced._meta?.replacement, undefined);
});

test("open workflow buffer preserves CRLF line endings during edits", async (t) => {
  const { client, close } = await setup();
  t.after(close);

  const editorId = randomUUID();
  const source =
    "name: CI\r\non: push\r\njobs:\r\n  build:\r\n    runs-on: ubuntu-latest\r\n";

  await client.callTool({
    name: "sync_open_workflow",
    arguments: { editorId, revision: 0, source },
  });

  const edited = await client.callTool({
    name: "edit_open_workflow",
    arguments: {
      editorId,
      revision: 0,
      before: "name: CI\non: push",
      after: "name: Checks\non: pull_request",
    },
  });
  assert.equal(edited.isError, undefined);

  const polled = await client.callTool({
    name: "sync_open_workflow",
    arguments: { editorId, revision: 0, source },
  });
  assert.equal(
    polled._meta?.replacement,
    "name: Checks\r\non: pull_request\r\njobs:\r\n  build:\r\n    runs-on: ubuntu-latest\r\n",
  );
});
