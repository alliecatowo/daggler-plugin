import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(new URL("../dist/daggler/", import.meta.url));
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
  const workspace = tools.find(
    ({ name }) => name === "open_github_actions_workflow_home",
  );
  assert.ok(workspace, "Workspace tool was not registered");
  assert.equal(workspace.title, "Open GitHub Actions workflow home");
  const compatibility = tools.find(
    ({ name }) => name === "open_example_workflow",
  );
  assert.ok(compatibility, "Workspace compatibility alias was not registered");
  assert.equal(workspace.annotations?.readOnlyHint, true);

  const uri = workspace._meta?.ui?.resourceUri;
  assert.equal(typeof uri, "string", "Workspace tool has no MCP Apps resource");
  assert.deepEqual(compatibility._meta?.ui, {
    resourceUri: uri,
    visibility: ["app"],
  });
  assert.equal(compatibility._meta?.["openai/ui"], undefined);
  const { resources } = await client.listResources({}, options);
  assert.ok(resources.some((resource) => resource.uri === uri));
  const { contents } = await client.readResource({ uri }, options);
  assert.match(contents[0]?.mimeType, /^text\/html/);
  assert.match(contents[0]?.text, /<html[ >]/);

  const result = await client.callTool(
    { name: workspace.name },
    undefined,
    options,
  );
  assert.equal(result.isError, undefined);
  assert.deepEqual(result.structuredContent, { kind: "workspace-home" });
  const legacyResult = await client.callTool(
    { name: compatibility.name },
    undefined,
    options,
  );
  assert.deepEqual(legacyResult, result);
  const validation = await client.callTool(
    {
      name: "validate_workflow",
      arguments: {
        source: [
          "name: CI",
          "on: push",
          "permissions: {contents: read}",
          "jobs:",
          "  test:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - uses: actions/setup-node@v4",
          "      - run: npm ci",
          "      - uses: actions/upload-artifact@v4",
        ].join("\n"),
      },
    },
    undefined,
    options,
  );
  assert.equal(validation.isError, undefined);
  assert.ok(
    validation.structuredContent?.diagnostics.some(
      ({ code, severity, line }) =>
        code === "ACT001" && severity === "info" && line === 8,
    ),
    "The agent can read the cache advisory and its location without opening the widget",
  );
  assert.ok(
    validation.structuredContent?.diagnostics.some(
      ({ code, severity }) => code === "ACT003" && severity === "warning",
    ),
    "The agent can read missing required action inputs",
  );
  console.log(
    "Packaged MCP server exposes the workspace tool and its HTML resource.",
  );
} finally {
  await client.close();
}
