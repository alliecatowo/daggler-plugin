import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerGitHubNativeExtensions } from "../src/native/index.ts";
import { makeReference, parseReference } from "../src/native/links.ts";

const app = {
  pluginId: "plugin_daggler_test",
  entrypointTool: "open_github_actions_workflow_home",
};
const repo = { owner: "Acme", repo: "pipeline" };
const target = { ...repo, runId: 147, attempt: 2 };
const repoUri = "daggler://github/repositories/Acme/pipeline";
const runUri = `${repoUri}/runs/147/attempts/2`;
const run = {
  id: 147,
  repository: { id: 77 },
  name: "CI",
  status: "completed",
  conclusion: "failure",
  run_attempt: 2,
  head_branch: "main",
  head_sha: "0123456789abcdef0123456789abcdef01234567",
  run_started_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:10:00Z",
};

test("native links put an exact verified target in one encoded app-path parameter", () => {
  const reference = makeReference(target, "CI", app);
  const expectedPath = "/repositories/Acme/pipeline/runs/147/attempts/2";
  assert.equal(reference.path, expectedPath);
  const web = new URL(reference.chatgptUrl!);
  assert.equal(web.origin, "https://chatgpt.com");
  assert.equal(
    web.pathname,
    "/plugins/plugin_daggler_test/app/open_github_actions_workflow_home",
  );
  assert.equal(web.searchParams.get("path"), expectedPath);
  assert.equal(new URL(reference.desktopUrl!).protocol, "codex:");
  assert.equal(new URL(reference.iosUrl!).protocol, "chatgpt:");
  assert.equal(makeReference(repo, "CI").chatgptUrl, undefined);
  assert.deepEqual(parseReference(new URL(runUri)), target);

  const scoped = {
    ...repo,
    branch: "feature/a+&b",
    pullRequestNumber: 17,
    status: "failure" as const,
  };
  const scopedReference = makeReference(scoped, "PR #17", app);
  assert.deepEqual(
    parseReference(new URL("daggler://github" + scopedReference.path)),
    scoped,
  );
  assert.equal(
    new URL(scopedReference.chatgptUrl!).searchParams.get("path"),
    scopedReference.path,
  );
  assert.equal(
    scopedReference.githubUrl,
    "https://github.com/Acme/pipeline/pull/17/checks",
  );
  for (const uri of [
    "https://github.com/repositories/Acme/pipeline",
    `${runUri}?redirect=https://untrusted.test`,
    `${repoUri}?pullRequestNumber=17&pullRequestNumber=18`,
    `${repoUri}?workflowId=1.5`,
    `${repoUri}?branch=`,
    `${repoUri}?workflow=some-name`,
    `${runUri}/trailing`,
    `${repoUri}/runs/0/attempts/2`,
    `${repoUri}/runs/9007199254740993/attempts/2`,
    "daggler://github/repositories/Acme/%2E%2E%2Fescape",
  ])
    assert.equal(parseReference(new URL(uri)), undefined);
});

test("MCP advertises app-only mention search and rechecks auth on mentions, reads and deep links", async (context) => {
  const calls: string[] = [];
  let scopes = ["other:read"];
  let authInfo: AuthInfo | undefined;
  let capabilities: unknown;
  let repoGranted = true;
  let runListStatus = 200;
  const mcp = new McpServer({ name: "native-test", version: "1.0.0" });
  registerGitHubNativeExtensions(mcp, {
    authorize: async (auth) =>
      auth?.token === "oauth-linked" ? "github-user-credential" : undefined,
    resourceMetadataUrl:
      "https://daggler.test/.well-known/oauth-protected-resource/mcp",
    hostedPluginId: app.pluginId,
    fetch: async (url, options) => {
      const { pathname, href, searchParams } = new URL(String(url));
      calls.push(pathname);
      assert.equal(
        new Headers(options?.headers).get("authorization"),
        "token github-user-credential",
      );
      let response: Response;
      switch (pathname) {
        case "/user/installations":
          response = Response.json({
            total_count: 1,
            installations: [
              {
                id: 42,
                permissions: { actions: "read" },
                account: { login: "Acme" },
              },
            ],
          });
          break;
        case "/user/installations/42/repositories":
          if (!searchParams.has("page")) {
            const repositories = Array.from({ length: 100 }, (_, index) => ({
              id: 1_000 + index,
              owner: { login: "Acme" },
              name: `unrelated-${index}`,
              private: true,
              default_branch: "main",
            }));
            const next = new URL(href);
            next.searchParams.set("page", "2");
            response = Response.json(
              {
                total_count: repositories.length + Number(repoGranted),
                repositories,
              },
              { headers: { link: `<${next.href}>; rel="next"` } },
            );
            break;
          }
          response = Response.json({
            total_count: Number(repoGranted),
            repositories: repoGranted
              ? [
                  {
                    id: 77,
                    owner: { login: "Acme" },
                    name: "pipeline",
                    private: true,
                    default_branch: "main",
                  },
                ]
              : [],
          });
          break;
        case "/repos/Acme/pipeline/actions/runs":
          response =
            runListStatus === 200
              ? Response.json({ total_count: 1, workflow_runs: [run] })
              : Response.json(
                  { message: "Unavailable" },
                  { status: runListStatus },
                );
          break;
        case "/repos/Acme/pipeline/actions/runs/147":
        case "/repos/Acme/pipeline/actions/runs/147/attempts/2":
          response = Response.json(run);
          break;
        case "/repos/Acme/pipeline/actions/runs/147/attempts/2/jobs":
          response = Response.json({ total_count: 0, jobs: [] });
          break;
        default:
          assert.fail(`Unexpected GitHub path: ${pathname}`);
      }
      Object.defineProperty(response, "url", { value: href });
      return response;
    },
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const sendFromServer = serverTransport.send.bind(serverTransport);
  serverTransport.send = (payload, options) => {
    if (
      "result" in payload &&
      payload.result &&
      "capabilities" in payload.result
    ) {
      capabilities = payload.result.capabilities;
    }
    return sendFromServer(payload, options);
  };
  const sendFromClient = clientTransport.send.bind(clientTransport);
  clientTransport.send = (payload, options) =>
    sendFromClient(payload, {
      ...options,
      authInfo: authInfo && { ...authInfo, scopes },
    });
  const client = new Client({ name: "native-test-client", version: "1.0.0" });
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(() => client.close());
  context.after(() => mcp.close());

  assert.deepEqual((capabilities as { extensions: unknown }).extensions, {
    "openai/mentions": { searchTool: "search_mentions" },
  });
  const { tools } = await client.listTools();
  const searchTool = tools.find((tool) => tool.name === "search_mentions");
  assert.equal(searchTool?.annotations?.readOnlyHint, true);
  assert.deepEqual(searchTool?._meta?.ui, { visibility: ["app"] });

  const search = (query: string) =>
    client.callTool({ name: "search_mentions", arguments: { query } });
  assert.equal((await search("pipeline")).isError, true);
  await assert.rejects(client.readResource({ uri: runUri }), /Connect GitHub/);
  authInfo = { token: "oauth-linked", clientId: "native-test-client", scopes };
  assert.equal((await search("pipeline")).isError, true);
  assert.deepEqual(calls, []);

  scopes = ["ci:read"];
  const repoSearch = await search("pipeline");
  assert.match(
    JSON.stringify(repoSearch.structuredContent),
    new RegExp(repoUri),
  );
  for (const query of ["acme/pipeline CI", "acme/pipeline#147"]) {
    const result = await search(query);
    assert.match(JSON.stringify(result.structuredContent), new RegExp(runUri));
  }
  const exact = await search("ACME/PIPELINE");
  assert.deepEqual(
    (exact.structuredContent?.items as Array<{ uri: string }>).map(
      ({ uri }) => uri,
    ),
    [repoUri, runUri],
  );
  const prefix = await search("acme/pipe");
  assert.deepEqual(
    (prefix.structuredContent?.items as Array<{ uri: string }>).map(
      ({ uri }) => uri,
    ),
    [repoUri],
  );
  assert.deepEqual(
    (await search("acme/pipeline nonexistent")).structuredContent,
    { items: [] },
  );
  const link = await client.callTool({
    name: "get_github_link",
    arguments: { ...repo, runId: 147 },
  });
  assert.equal(
    link.structuredContent?.path,
    "/repositories/Acme/pipeline/runs/147/attempts/2",
  );
  assert.match(
    JSON.stringify(link),
    /https:\/\/chatgpt\.com\/plugins\/plugin_daggler_test\/app\/open_github_actions_workflow_home\?/,
  );
  const scoped = await client.callTool({
    name: "get_github_link",
    arguments: { ...repo, branch: "release/a", pullRequestNumber: 17 },
  });
  assert.equal(scoped.isError, undefined);
  assert.equal(
    scoped.structuredContent?.path,
    "/repositories/Acme/pipeline?pullRequestNumber=17&branch=release%2Fa",
  );
  const scopedResource = await client.readResource({
    uri: repoUri + "?pullRequestNumber=17&branch=release%2Fa",
  });
  const data = JSON.parse(String(scopedResource.contents[0]?.text));
  assert.equal(data.pullRequestNumber, 17);
  assert.equal(data.branch, "release/a");
  assert.equal(
    (
      await client.callTool({
        name: "get_github_link",
        arguments: { ...target, pullRequestNumber: 17 },
      })
    ).isError,
    true,
  );
  const resource = await client.readResource({ uri: runUri });
  const text = resource.contents[0]?.text;
  assert.equal(typeof text, "string");
  assert.equal(JSON.parse(String(text)).run.attempt, 2);
  assert.doesNotMatch(JSON.stringify(resource), /github-user-credential/);

  runListStatus = 404;
  assert.deepEqual((await search("acme/pipeline")).structuredContent, {
    items: [],
  });
  runListStatus = 401;
  const expired = await search("acme/pipeline");
  assert.equal(expired.isError, true);
  assert.ok(expired._meta?.["mcp/www_authenticate"]);

  repoGranted = false;
  const before = calls.length;
  assert.deepEqual((await search("acme/pipeline")).structuredContent, {
    items: [],
  });
  assert.ok(!calls.slice(before).some((path) => path.startsWith("/repos/")));
  assert.deepEqual((await search("acme/pipeline CI")).structuredContent, {
    items: [],
  });
  await assert.rejects(client.readResource({ uri: runUri }), /not available/);
  assert.equal(
    (await client.callTool({ name: "get_github_link", arguments: target }))
      .isError,
    true,
  );
});
