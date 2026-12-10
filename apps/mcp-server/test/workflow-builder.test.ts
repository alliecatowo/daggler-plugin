import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createMcpServer } from "../src/server.ts";

test("the sidebar shortcut and native form both create reviewable local drafts", async (t) => {
  const server = createMcpServer();
  const client = new Client(
    { name: "builder-test", version: "1.0" },
    { capabilities: { elicitation: { form: {} } } },
  );
  let cancel = false;
  client.setRequestHandler(ElicitRequestSchema, async (req) => {
    assert.equal(req.params.mode, "form");
    return cancel
      ? { action: "cancel" }
      : {
          action: "accept",
          content: {
            name: "Test",
            filename: "checks.yaml",
            event: "pull_request",
            command: "npm test",
          },
        };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  const tools = await client.listTools();
  const home = tools.tools.find(
    (tool) => tool.name === "open_workflow_workspace",
  );
  assert.equal(home?.title, "Daggler");
  const metadata = home?._meta?.["openai/ui"] as {
    preferredModelDisplayMode?: string;
    entrypoints: {
      type: string;
      quickAction?: { title: string; target: { name: string } };
    }[];
  };
  assert.equal(metadata.preferredModelDisplayMode, "fullscreen");
  assert.deepEqual(
    metadata.entrypoints.map(({ type }) => type),
    ["global", "thread"],
  );
  const action = metadata.entrypoints.find(
    ({ type }) => type === "global",
  )?.quickAction;
  assert.equal(action?.title, "New workflow");
  const name = action?.target.name;
  assert.equal(name, "open_workflow_builder");
  const workspace = await client.callTool({ name: "open_workflow_workspace" });
  assert.equal(workspace.structuredContent?.kind, "workflow-workspace");
  const open = await client.callTool({ name, arguments: {} });
  assert.equal(
    (open._meta?.workflowDocument as { view: string }).view,
    "create",
  );
  const chosen = await client.callTool({ name, arguments: { form: true } });
  assert.equal(chosen.structuredContent?.path, ".github/workflows/checks.yaml");
  assert.match(
    (chosen._meta?.workflowDocument as { source: string }).source,
    /run: npm test/,
  );
  assert.equal(chosen.structuredContent?.newFile, true);
  cancel = true;
  const cancelled = await client.callTool({ name, arguments: { form: true } });
  assert.equal(cancelled.structuredContent?.kind, "workflow-builder-cancelled");
  assert.equal(cancelled._meta?.workflowDocument, undefined);
});
