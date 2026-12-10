import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("../dist/daggler/", import.meta.url));
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["apps/mcp-server/dist/stdio.mjs"],
  cwd: root,
  stderr: "inherit",
});
const client = new Client({ name: "daggler-smoke", version: "0.1.0" });

try {
  const options = { timeout: 10_000 };
  await client.connect(transport, options);
  const { tools } = await client.listTools({}, options);
  const example = tools.find(({ name }) => name === "open_example_workflow");
  assert.ok(example, "Example tool was not registered");
  assert.equal(example.annotations?.readOnlyHint, true);

  assert.deepEqual(example._meta?.["openai/ui"]?.entrypoints ?? [], []);
  const workspace = tools.find(
    ({ name }) => name === "open_workflow_workspace",
  );
  assert.ok(workspace, "Workspace tool was not registered");
  assert.equal(workspace.title, "Daggler");
  const entry = workspace._meta?.["openai/ui"];
  assert.equal(entry?.preferredModelDisplayMode, "fullscreen");
  assert.deepEqual(
    entry?.entrypoints?.map(({ type }) => type),
    ["global", "thread"],
  );
  assert.equal(entry.entrypoints[0].quickAction?.title, "New workflow");
  assert.deepEqual(entry.entrypoints[0].quickAction?.target, {
    type: "tool",
    name: "open_workflow_builder",
    arguments: {},
  });

  const uri = workspace._meta?.ui?.resourceUri;
  assert.equal(typeof uri, "string", "Workspace tool has no MCP Apps resource");
  assert.equal(example._meta?.ui?.resourceUri, uri);
  const { resources } = await client.listResources({}, options);
  assert.ok(resources.some((resource) => resource.uri === uri));
  const { contents } = await client.readResource({ uri }, options);
  assert.match(contents[0]?.mimeType, /^text\/html/);
  assert.match(contents[0]?.text, /<html[ >]/);

  const home = await client.callTool(
    { name: workspace.name },
    undefined,
    options,
  );
  assert.equal(home.isError, undefined);
  assert.equal(home.structuredContent?.kind, "workflow-workspace");

  const result = await client.callTool(
    { name: example.name },
    undefined,
    options,
  );
  assert.equal(result.isError, undefined);
  assert.ok(result.structuredContent, "Example returned no UI data");
  console.log(
    "Packaged MCP server exposes Daggler workspace entrypoints, its New workflow shortcut, and the separate example.",
  );
} finally {
  await client.close();
}
