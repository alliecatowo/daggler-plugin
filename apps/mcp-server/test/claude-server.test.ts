import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import {
  createMcpServer,
  CLAUDE_WORKFLOW_RESOURCE_URI,
} from "../src/server.ts";
import { WorkflowDraftStore } from "../src/drafts/index.ts";

test("claude platform server emits zero OpenAI metadata, tools, capabilities, or ChatGPT copy", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "daggler-claude-ui-"));
  const htmlPath = join(dir, "index.html");
  await writeFile(
    htmlPath,
    "<!doctype html><html><head><title>Daggler for Claude</title></head><body>ok</body></html>",
  );
  const drafts = new WorkflowDraftStore(":memory:");
  t.after(async () => {
    drafts.close();
    await rm(dir, { recursive: true, force: true });
  });

  const server = createMcpServer({
    platform: "claude",
    uiFile: pathToFileURL(htmlPath),
    local: true,
    drafts,
    reviewer: {
      session: "claude-test-session",
      resourceMetadataUrl:
        "https://daggler.test/.well-known/oauth-protected-resource/mcp",
    },
  });

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "claude-desktop-test", version: "1.0.0" });
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const { tools } = await client.listTools();
  assert.ok(tools.length > 0);
  const toolNames = tools.map((tool) => tool.name);
  assert.ok(!toolNames.includes("open_workflow_file"));
  assert.ok(!toolNames.includes("get_open_workflow_path"));
  assert.ok(!toolNames.includes("search_mentions"));
  assert.ok(!toolNames.includes("read_repository_settings"));
  assert.ok(!toolNames.includes("update_repository_settings"));
  assert.ok(toolNames.includes("sync_open_workflow"));
  assert.ok(toolNames.includes("inspect_open_workflow"));
  assert.ok(toolNames.includes("edit_open_workflow"));

  const serializedTools = JSON.stringify(tools);
  assert.doesNotMatch(serializedTools, /openai\/|window\.openai|chatgpt/i);

  const { resources } = await client.listResources();
  assert.ok(resources.some((r) => r.uri === CLAUDE_WORKFLOW_RESOURCE_URI));
  const serializedResources = JSON.stringify(resources);
  assert.doesNotMatch(serializedResources, /openai\/|chatgpt/i);

  const read = await client.readResource({
    uri: CLAUDE_WORKFLOW_RESOURCE_URI,
  });
  const content = read.contents[0]!;
  assert.equal(content.mimeType, RESOURCE_MIME_TYPE);
  assert.ok("text" in content && content.text.includes("daggler-environment"));
  const serializedContent = JSON.stringify(content._meta ?? {});
  assert.doesNotMatch(serializedContent, /openai\/|chatgpt/i);
  assert.ok(content._meta && "ui" in content._meta);
});

test("claude server escapes special characters in injected environment metadata", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "daggler-claude-esc-"));
  const htmlPath = join(dir, "index.html");
  await writeFile(
    htmlPath,
    "<!doctype html><html><head><title>Daggler</title></head><body>ok</body></html>",
  );
  const server = createMcpServer({
    platform: "claude",
    uiFile: pathToFileURL(htmlPath),
    local: true,
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "claude-test", version: "1.0.0" });
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const read = await client.readResource({
    uri: CLAUDE_WORKFLOW_RESOURCE_URI,
  });
  const html = "text" in read.contents[0]! ? read.contents[0]!.text : "";
  assert.match(
    html,
    /<meta name="daggler-environment" content="&quot;|\{?&quot;/,
  );
  assert.doesNotMatch(html, /content='\{/);
});
