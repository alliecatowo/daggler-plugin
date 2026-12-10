import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { inspectWorkflow, WORKFLOW_EXAMPLE } from "@daggler/workflow";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHttpServer } from "../src/http.ts";
import { WORKFLOW_RESOURCE_URI } from "../src/server.ts";

async function serve() {
  const server = createHttpServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

test("MCP exposes the example throughout the tool and UI resource flow", async (t) => {
  const { server, baseUrl } = await serve();
  t.after(() => {
    server.close();
  });
  const client = new Client({ name: "daggler-test", version: "0.1.0" });
  t.after(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", baseUrl)),
  );

  const { tools } = await client.listTools();
  const example = tools.find((tool) => tool.name === "open_example_workflow");
  assert(example);
  assert.equal(example.annotations?.readOnlyHint, true);
  assert.deepEqual(example._meta?.ui, { resourceUri: WORKFLOW_RESOURCE_URI });
  assert.deepEqual(example._meta?.["openai/ui"], {
    entrypoints: [{ type: "global" }, { type: "thread" }],
  });

  const exampleResult = await client.callTool({
    name: example.name,
    arguments: {},
  });
  assert.notEqual(exampleResult.isError, true);
  const inspection = inspectWorkflow(WORKFLOW_EXAMPLE);
  assert.deepEqual(exampleResult.structuredContent, {
    sourceKind: "example",
    path: ".github/workflows/ci.yml",
    source: WORKFLOW_EXAMPLE,
    inspection,
  });

  const resource = await client.readResource({ uri: WORKFLOW_RESOURCE_URI });
  const view = resource.contents[0];
  assert(view && "text" in view);
  assert.equal(view.mimeType, RESOURCE_MIME_TYPE);
  assert.match(view.text, /<html/i);
  assert.deepEqual(view._meta?.["openai/ui"], {
    availableDisplayModes: ["inline", "fullscreen"],
    preferredDisplayMode: "inline",
  });

  const file = tools.find((tool) => tool.name === "open_workflow_file");
  assert(file);
  assert.deepEqual(file._meta?.["openai/ui"], {
    entrypoints: [{ type: "file", extensions: [".yaml", ".yml"] }],
  });
  const resourceUri = "file:///workflow.yml";
  const fileResult = await client.callTool({
    name: file.name,
    arguments: {
      file: { name: "workflow.yml", resourceUri },
    },
  });
  assert.notEqual(fileResult.isError, true);
  assert(!JSON.stringify(fileResult).includes(resourceUri));

  const validation = await client.callTool({
    name: "validate_workflow",
    arguments: { source: WORKFLOW_EXAMPLE },
  });
  assert.notEqual(validation.isError, true);
  assert.deepEqual(validation.structuredContent, inspection);

  const brokenSource = WORKFLOW_EXAMPLE.replace(
    "needs: build",
    "needs: missing",
  );
  const broken = await client.callTool({
    name: "validate_workflow",
    arguments: { source: brokenSource },
  });
  assert.notEqual(broken.isError, true);
  const brokenInspection = inspectWorkflow(brokenSource);
  assert.deepEqual(broken.structuredContent, brokenInspection);
  assert.deepEqual(brokenInspection.diagnostics[0]?.repair, {
    type: "job.removeNeed",
    jobId: "test",
    need: "missing",
  });
  const validationTool = tools.find(({ name }) => name === "validate_workflow");
  assert.match(JSON.stringify(validationTool?.outputSchema), /"repair":\{/);
});

test("local transport rejects untrusted Host and Origin headers", async (t) => {
  const { server, baseUrl } = await serve();
  t.after(() => {
    server.close();
  });
  const health = await fetch(new URL("/healthz", baseUrl));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

  const originResponse = await fetch(new URL("/mcp", baseUrl), {
    headers: { origin: "https://untrusted.example" },
  });
  assert.equal(originResponse.status, 403);
  await originResponse.text();

  const hostResponse = await new Promise<number | undefined>(
    (resolve, reject) => {
      request(
        new URL("/mcp", baseUrl),
        { headers: { host: "untrusted.example" } },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      )
        .on("error", reject)
        .end();
    },
  );
  assert.equal(hostResponse, 403);
});
