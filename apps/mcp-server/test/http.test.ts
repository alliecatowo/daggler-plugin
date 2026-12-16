import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { inspectWorkflow, WORKFLOW_EXAMPLE } from "@daggler/workflow";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { createDagglerAuth } from "../src/auth/index.ts";
import { createCiEvents } from "../src/events/index.ts";
import { WorkflowDraftStore } from "../src/drafts/index.ts";
import { createHttpServer } from "../src/http.ts";
import { newWorkflowShortcut } from "../src/workflow-builder.ts";
import { WORKFLOW_RESOURCE_URI } from "../src/server.ts";

async function serve(options?: Parameters<typeof createHttpServer>[0]) {
  const server = createHttpServer(options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  return { server, baseUrl: `http://127.0.0.1:${address.port}` };
}

test("MCP opens the workspace and exposes file handling and static validation", async (t) => {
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
  const workspace = tools.find(
    (tool) => tool.name === "open_github_actions_workflow_home",
  );
  assert(workspace);
  assert.equal(workspace.title, "Open GitHub Actions workflow home");
  const compatibility = tools.find(
    (tool) => tool.name === "open_example_workflow",
  );
  assert(compatibility);
  assert.deepEqual(compatibility._meta?.ui, {
    resourceUri: WORKFLOW_RESOURCE_URI,
    visibility: ["app"],
  });
  assert.equal(compatibility._meta?.["openai/ui"], undefined);
  assert.deepEqual(workspace.annotations, {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  assert.deepEqual(workspace._meta?.ui, { resourceUri: WORKFLOW_RESOURCE_URI });
  assert.deepEqual(workspace._meta?.["openai/ui"], {
    preferredModelDisplayMode: "fullscreen",
    entrypoints: [
      { type: "global", quickAction: newWorkflowShortcut },
      { type: "thread" },
    ],
  });

  const workspaceResult = await client.callTool({
    name: workspace.name,
    arguments: {},
  });
  assert.notEqual(workspaceResult.isError, true);
  assert.deepEqual(workspaceResult.structuredContent, {
    kind: "workspace-home",
  });
  assert.equal(workspaceResult._meta?.githubAvailable, false);
  const compatibilityResult = await client.callTool({
    name: compatibility.name,
    arguments: {},
  });
  assert.deepEqual(compatibilityResult, workspaceResult);
  const inspection = inspectWorkflow(WORKFLOW_EXAMPLE);

  const resource = await client.readResource({ uri: WORKFLOW_RESOURCE_URI });
  const view = resource.contents[0];
  assert(view && "text" in view);
  assert.equal(view.mimeType, RESOURCE_MIME_TYPE);
  assert.match(view.text, /<html/i);
  assert.deepEqual(view._meta?.["openai/ui"], {
    availableDisplayModes: ["inline", "fullscreen", "pip"],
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

  const withActionHints = `on: push
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
      - uses: actions/upload-artifact@v4
`;
  const hints = await client.callTool({
    name: "validate_workflow",
    arguments: { source: withActionHints },
  });
  assert.notEqual(hints.isError, true);
  assert.deepEqual(hints.structuredContent, inspectWorkflow(withActionHints));
  assert.match(
    JSON.stringify(hints.structuredContent),
    /"code":"ACT001".*?"severity":"info"/,
  );
  assert.match(
    JSON.stringify(hints.structuredContent),
    /"code":"ACT003".*?"severity":"warning"/,
  );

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

test("serves the configured publishing challenge and identifies the deployed commit", async (t) => {
  const path = "/.well-known/openai-apps-challenge";
  const noChallenge = await serve();
  t.after(() => noChallenge.server.close());
  assert.equal((await fetch(new URL(path, noChallenge.baseUrl))).status, 404);

  const commit = "a".repeat(40);
  const token = "openai-domain-verification=review-token";
  const configured = await serve({
    buildRevision: commit,
    appsChallenge: token,
  });
  t.after(() => configured.server.close());
  const challenge = await fetch(new URL(path, configured.baseUrl));
  assert.equal(challenge.status, 200);
  assert.equal(
    challenge.headers.get("content-type"),
    "text/plain; charset=utf-8",
  );
  assert.equal(await challenge.text(), token);
  const health = await fetch(new URL("/healthz", configured.baseUrl));
  assert.deepEqual(await health.json(), { status: "ok", commit });
  assert.throws(() => createHttpServer({ appsChallenge: "two\nlines" }));
});

test("development root redirects to the live browser preview", async (t) => {
  const { server, baseUrl } = await serve({ devPreviewPort: 5173 });
  t.after(() => server.close());

  const root = await fetch(baseUrl, { redirect: "manual" });
  assert.equal(root.status, 307);
  assert.equal(root.headers.get("location"), "http://127.0.0.1:5173/");
  assert.equal(root.headers.get("cache-control"), "no-store");

  const health = await fetch(new URL("/healthz", baseUrl));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });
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

test("protected event methods challenge over HTTP and preserve public discovery", async (t) => {
  const encryptionKey = Buffer.alloc(32, 1);
  const localAuth = createDagglerAuth({
    origin: "https://daggler.example",
    clientId: "test-client",
    clientSecret: "test-secret",
    databasePath: ":memory:",
    encryptionKey,
  });
  const validToken = "a".repeat(43);
  const unscopedToken = "b".repeat(43);
  const auth = {
    ...localAuth,
    async verifyAccessToken(token: string) {
      if (token !== validToken && token !== unscopedToken)
        throw new InvalidTokenError();
      return {
        clientId: "test-client",
        token,
        resource: new URL("https://daggler.example/mcp"),
        scopes: token === validToken ? ["ci:read"] : [],
      };
    },
  };
  const events = createCiEvents({
    databasePath: ":memory:",
    encryptionKey,
    githubSecret: "test-only-github-webhook-secret",
    githubSubscriptionGrant: async (authInfo) =>
      authInfo?.token === validToken
        ? {
            id: "test-grant",
            identity: { userId: 123, accessToken: "test-github-token" },
          }
        : undefined,
    githubIdentityForGrant: async () => undefined,
    revokeGitHubUser() {},
  });
  const drafts = new WorkflowDraftStore(":memory:");
  const { server, baseUrl } = await serve({
    auth,
    events,
    drafts,
    buildRevision: "a".repeat(40),
  });
  t.after(async () => {
    server.close();
    await events.close();
    drafts.close();
    localAuth.close();
  });

  const client = new Client({
    name: "Daggler hosted fixture",
    version: "1.0.0",
  });
  t.after(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", baseUrl)),
  );
  const { tools } = await client.listTools();
  const createDraft = tools.find(
    ({ name }) => name === "create_workflow_draft",
  );
  const reopenDraft = tools.find(({ name }) => name === "get_workflow_draft");
  const uri = (createDraft?._meta?.ui as { resourceUri?: string } | undefined)
    ?.resourceUri;
  assert.equal(uri, "ui://daggler/private-draft-v15.html");
  assert.deepEqual(reopenDraft?._meta?.ui, { resourceUri: uri });
  const workflowUri = "ui://daggler/workflow-v15.html";
  assert.ok(!tools.some(({ name }) => name === "open_daggler_workspace"));
  const edit = tools.find(({ name }) => name === "apply_workflow_edit");
  assert.deepEqual(edit?.annotations, {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  });
  const workspace = tools.find(
    ({ name }) => name === "open_github_actions_workflow_home",
  );
  const previewDiff = tools.find(
    ({ name }) => name === "preview_workflow_diff",
  );
  assert.deepEqual(workspace?._meta?.ui, { resourceUri: workflowUri });
  assert.deepEqual(previewDiff?._meta?.ui, { resourceUri: workflowUri });
  for (const [currentUri, legacyUri] of [
    [workflowUri, WORKFLOW_RESOURCE_URI],
    [workflowUri, "ui://daggler/workflow-v2.html"],
    [workflowUri, "ui://daggler/workflow-v3.html"],
    [workflowUri, "ui://daggler/workflow-v4.html"],
    [workflowUri, "ui://daggler/workflow-v5.html"],
    [workflowUri, "ui://daggler/workflow-v6.html"],
    [workflowUri, "ui://daggler/workflow-v7.html"],
    [workflowUri, "ui://daggler/workflow-v8.html"],
    [workflowUri, "ui://daggler/workflow-v9.html"],
    [workflowUri, "ui://daggler/workflow-v10.html"],
    [workflowUri, "ui://daggler/workflow-v11.html"],
    [workflowUri, "ui://daggler/workflow-v12.html"],
    [workflowUri, "ui://daggler/workflow-v13.html"],
    [workflowUri, "ui://daggler/workflow-v14.html"],
    [uri, "ui://daggler/private-draft.html"],
    [uri, "ui://daggler/private-draft-v2.html"],
    [uri, "ui://daggler/private-draft-v3.html"],
    [uri, "ui://daggler/private-draft-v4.html"],
    [uri, "ui://daggler/private-draft-v5.html"],
    [uri, "ui://daggler/private-draft-v6.html"],
    [uri, "ui://daggler/private-draft-v7.html"],
    [uri, "ui://daggler/private-draft-v8.html"],
    [uri, "ui://daggler/private-draft-v9.html"],
    [uri, "ui://daggler/private-draft-v10.html"],
    [uri, "ui://daggler/private-draft-v11.html"],
    [uri, "ui://daggler/private-draft-v12.html"],
    [uri, "ui://daggler/private-draft-v13.html"],
    [uri, "ui://daggler/private-draft-v14.html"],
  ]) {
    const [current, legacy] = await Promise.all([
      client.readResource({ uri: currentUri }),
      client.readResource({ uri: legacyUri }),
    ]);
    assert.equal(current.contents[0]?.mimeType, RESOURCE_MIME_TYPE);
    assert.equal(legacy.contents[0]?.uri, legacyUri);
    assert.deepEqual(current.contents[0], {
      ...legacy.contents[0],
      uri: currentUri,
    });
  }
  const {
    contents: [draftView],
  } = await client.readResource({ uri });
  assert.deepEqual(draftView?._meta?.["openai/ui"], {
    availableDisplayModes: ["inline", "fullscreen"],
    preferredDisplayMode: "fullscreen",
  });

  const delivery = {
    mode: "webhook",
    url: "https://chatgpt.com/events/verified",
  };
  const event = {
    name: "ci.run.completed",
    arguments: { owner: "test-owner", repo: "test-repo" },
  };
  function call(method: string, params?: object, authorization?: string) {
    const headers = new Headers({
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    });
    if (authorization) headers.set("Authorization", authorization);
    return fetch(new URL("/mcp", baseUrl), {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  }

  const catalog = await call("events/list");
  assert.equal(catalog.status, 200);
  assert.equal((await catalog.json()).result.events.length, 3);

  const unauthenticated = await call("events/subscribe", {
    ...event,
    delivery: {
      ...delivery,
      secret: `whsec_${Buffer.alloc(32, 9).toString("base64")}`,
    },
  });
  assert.equal(unauthenticated.status, 401);
  assert.equal(
    unauthenticated.headers.get("WWW-Authenticate"),
    `Bearer resource_metadata="${auth.resourceMetadataUrl}", scope="ci:read"`,
  );
  await unauthenticated.json();

  const unsubscribe = { ...event, delivery };
  const invalid = await call(
    "events/unsubscribe",
    unsubscribe,
    "Bearer invalid",
  );
  assert.equal(invalid.status, 401);
  assert.match(
    invalid.headers.get("WWW-Authenticate") ?? "",
    /error="invalid_token"/,
  );
  await invalid.json();

  const unscoped = await call(
    "events/unsubscribe",
    unsubscribe,
    `Bearer ${unscopedToken}`,
  );
  assert.equal(unscoped.status, 403);
  assert.match(
    unscoped.headers.get("WWW-Authenticate") ?? "",
    /scope="ci:read", error="insufficient_scope"/,
  );
  await unscoped.json();

  const authorized = await call(
    "events/unsubscribe",
    unsubscribe,
    `Bearer ${validToken}`,
  );
  assert.equal(authorized.status, 200);
  assert.deepEqual((await authorized.json()).result, {});
});
