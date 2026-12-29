import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const staging = process.argv[2]
  ? resolve(process.argv[2])
  : join(root, "dist/daggler-claude");
const archive = join(dirnameOf(staging), "daggler-claude.mcpb");

function dirnameOf(p) {
  return resolve(p, "..");
}

// Allow @daggler/workflow's AGENT001-003 rule reference to openai/codex-action.
const forbidden =
  /@openai\/|window\.openai|\bopenai\/(?!codex-action\b)|chatgpt/i;

const manifest = JSON.parse(
  await readFile(join(staging, "manifest.json"), "utf8"),
);
assert.equal(manifest.manifest_version, "0.3");
assert.equal(manifest.name, "daggler-claude");
assert.equal(manifest.server?.type, "node");
assert.equal(manifest.server?.entry_point, "server/claude-stdio.mjs");
assert.doesNotMatch(JSON.stringify(manifest), forbidden);

const zipEntries = execFileSync("unzip", ["-Z1", archive], {
  encoding: "utf8",
})
  .trim()
  .split("\n");
for (const required of [
  "manifest.json",
  "server/claude-stdio.mjs",
  "ui/index.html",
  "skills/claude-setup/SKILL.md",
]) {
  assert.ok(zipEntries.includes(required), `Missing ${required} in ${archive}`);
}

const uiHtml = await readFile(join(staging, "ui/index.html"), "utf8");
assert.doesNotMatch(
  uiHtml,
  forbidden,
  "Claude UI bundle must not contain any OpenAI or ChatGPT references",
);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["server/claude-stdio.mjs"],
  cwd: staging,
  stderr: "inherit",
});
const client = new Client({ name: "claude-desktop-smoke", version: "1.0.0" });

try {
  const options = { timeout: 10_000 };
  await client.connect(transport, options);

  const { tools } = await client.listTools({}, options);
  const serializedTools = JSON.stringify(tools);
  assert.doesNotMatch(
    serializedTools,
    forbidden,
    "Claude tool schemas must not contain OpenAI or ChatGPT references",
  );
  assert.ok(tools.some((t) => t.name === "open_github_actions_workflow_home"));
  assert.ok(tools.some((t) => t.name === "validate_workflow"));
  assert.ok(tools.some((t) => t.name === "sync_open_workflow"));

  const { resources } = await client.listResources({}, options);
  const workflowResource = resources.find(
    (r) => r.uri === "ui://daggler/claude/workflow.html",
  );
  assert.ok(workflowResource, "Missing ui://daggler/claude/workflow.html");
  assert.doesNotMatch(JSON.stringify(resources), forbidden);

  const { contents } = await client.readResource(
    { uri: workflowResource.uri },
    options,
  );
  const content = contents[0];
  assert.equal(content?.mimeType, "text/html;profile=mcp-app");
  assert.match(content?.text ?? "", /daggler-environment/);
  assert.doesNotMatch(JSON.stringify(content?._meta ?? {}), forbidden);
  assert.doesNotMatch(content?.text ?? "", forbidden);

  const home = await client.callTool(
    { name: "open_github_actions_workflow_home" },
    undefined,
    options,
  );
  assert.equal(home.isError, undefined);
  assert.deepEqual(home.structuredContent, { kind: "workspace-home" });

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
        ].join("\n"),
      },
    },
    undefined,
    options,
  );
  assert.equal(validation.isError, undefined);
  assert.ok(
    validation.structuredContent?.diagnostics?.some(
      (d) => d.code === "ACT001" && d.severity === "info",
    ),
  );

  const sync = await client.callTool(
    {
      name: "sync_open_workflow",
      arguments: {
        editorId: "11111111-1111-4111-8111-111111111111",
        source: "name: CI\non: push\n",
        revision: 0,
      },
    },
    undefined,
    options,
  );
  assert.equal(sync.isError, undefined);

  console.log(
    "Verified Claude .mcpb bundle, manifest, stdio MCP Apps resource, tools, and zero OpenAI references.",
  );
} finally {
  await client.close();
}
