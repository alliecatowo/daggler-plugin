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
  assert.equal(example.title, "Daggler");
  assert.equal(example.annotations?.readOnlyHint, true);

  const uri = example._meta?.ui?.resourceUri;
  assert.equal(typeof uri, "string", "Example tool has no MCP Apps resource");
  const { resources } = await client.listResources({}, options);
  assert.ok(resources.some((resource) => resource.uri === uri));
  const { contents } = await client.readResource({ uri }, options);
  assert.match(contents[0]?.mimeType, /^text\/html/);
  assert.match(contents[0]?.text, /<html[ >]/);

  const result = await client.callTool(
    { name: example.name },
    undefined,
    options,
  );
  assert.equal(result.isError, undefined);
  assert.ok(result.structuredContent, "Example returned no UI data");
  console.log(
    "Packaged MCP server exposes the example tool and its HTML resource.",
  );
} finally {
  await client.close();
}
