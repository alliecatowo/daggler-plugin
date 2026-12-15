import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { OPENAI_SETTINGS_CAPABILITY_KEY } from "@openai/mcp-extensions";
import { AuthStore, now } from "../src/auth/storage.ts";
import { registerGitHubTools } from "../src/github/tools.ts";
import { registerRepositorySettings } from "../src/native/repository-settings.ts";

test("native repository settings stay within the linked connection and installed repository", async (t) => {
  const store = new AuthStore(":memory:", Buffer.alloc(32, 9));
  const account = {
    userId: 12,
    login: "acme-user",
    accessToken: "github-test",
  };
  const firstConnection = "a".repeat(43);
  const secondConnection = "b".repeat(43);
  for (const id of [firstConnection, secondConnection]) {
    store.set("connection", id, account, now() + 300);
  }
  const resourceMetadataUrl =
    "https://daggler.example/.well-known/oauth-protected-resource/mcp";
  let identity: AuthInfo | undefined;
  let repositoryId: number | null = 72;
  let githubCalls = 0;
  let pagedDiscovery = false;
  const calls: string[] = [];
  const fetchGitHub: typeof fetch = async (input, options) => {
    githubCalls++;
    assert.equal(
      new Headers(options?.headers).get("authorization"),
      "token github-test",
    );
    const url = new URL(String(input));
    calls.push(url.pathname);
    let response: Response;
    if (url.pathname === "/user/installations") {
      response = Response.json({
        total_count: 1,
        installations: [
          {
            id: 7,
            permissions: { actions: "read" },
            account: { login: "Acme" },
          },
        ],
      });
    } else if (
      url.pathname === "/user/installations/7/repositories" &&
      pagedDiscovery
    ) {
      const fixture = (id: number, name: string) => ({
        id,
        owner: { login: "Acme" },
        name,
        private: true,
        default_branch: "main",
      });
      const page = Number(url.searchParams.get("page") ?? 1);
      const next = new URL(url);
      next.searchParams.set("page", "2");
      response = Response.json(
        {
          total_count: 21,
          repositories:
            page === 1
              ? Array.from({ length: 20 }, (_, index) =>
                  fixture(index + 200, "fixture-" + index),
                )
              : [fixture(900, "archived-fixture")],
        },
        page === 1
          ? { headers: { Link: `<${next.href}>; rel="next"` } }
          : undefined,
      );
    } else if (url.pathname === "/user/installations/7/repositories") {
      response = Response.json({
        total_count: repositoryId === null ? 0 : 1,
        repositories:
          repositoryId === null
            ? []
            : [
                {
                  id: repositoryId,
                  owner: { login: "Acme" },
                  name: "pipeline",
                  private: true,
                  default_branch: "main",
                },
              ],
      });
    } else {
      assert.fail(`Unexpected GitHub path: ${url.pathname}`);
    }
    Object.defineProperty(response, "url", { value: url.href });
    return response;
  };
  async function authorize(auth: AuthInfo | undefined) {
    if (!auth) return;
    const connection = store.get("connection", auth.token);
    if (connection) return { id: auth.token, identity: connection };
  }
  const server = new McpServer({ name: "daggler-settings", version: "1.0.0" });
  const defaultRepository = registerRepositorySettings(server, {
    authorize,
    get: (id) => store.getRepositoryPreference(id),
    set: (id, preference) => store.setRepositoryPreference(id, preference),
    resourceMetadataUrl,
    fetch: fetchGitHub,
  });
  registerGitHubTools(server, {
    authorize: async (auth) => (await authorize(auth))?.identity.accessToken,
    resourceMetadataUrl,
    workflowResourceUri: "ui://daggler/workflow.html",
    fetch: fetchGitHub,
    defaultRepository,
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const send = clientTransport.send.bind(clientTransport);
  clientTransport.send = (message, options) =>
    send(message, { ...options, authInfo: identity });
  const client = new Client({ name: "settings-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    store.close();
  });

  const capability = {
    readTool: "read_repository_settings",
    updateTool: "update_repository_settings",
  };
  assert.deepEqual(
    client.getServerCapabilities()?.experimental?.[
      OPENAI_SETTINGS_CAPABILITY_KEY
    ],
    capability,
  );
  const read = () =>
    client.callTool({ name: capability.readTool, arguments: {} });
  const update = (defaultRepository: string) =>
    client.callTool({
      name: capability.updateTool,
      arguments: { set: { defaultRepository } },
    });
  const picker = (includeDefault?: boolean) =>
    client.callTool({
      name: "list_repositories",
      arguments: { includeDefault },
    });

  const anonymous = await read();
  assert.equal(anonymous.isError, true);
  assert.match(
    String(anonymous._meta?.["mcp/www_authenticate"]),
    /scope="ci:read"/,
  );
  assert.equal((await update("Acme/pipeline")).isError, true);
  identity = {
    token: firstConnection,
    clientId: "client",
    scopes: ["other:read"],
  };
  assert.equal((await read()).isError, true);
  assert.equal(githubCalls, 0);

  identity.scopes = ["ci:read"];
  const empty = await read();
  assert.deepEqual(empty.structuredContent?.values, { defaultRepository: "" });
  assert.deepEqual(
    await update("acme/pipeline").then(
      (result) => result.structuredContent?.values,
    ),
    { defaultRepository: "Acme/pipeline" },
  );
  assert.deepEqual((await read()).structuredContent?.values, {
    defaultRepository: "Acme/pipeline",
  });
  assert.equal(
    (await update("https://github.com/acme/pipeline")).isError,
    true,
  );
  assert.equal((await update("Acme/uninstalled")).isError, true);
  assert.equal(
    (await picker()).structuredContent?.defaultRepository,
    undefined,
  );
  assert.deepEqual((await picker(true)).structuredContent?.defaultRepository, {
    owner: "Acme",
    repo: "pipeline",
    repositoryId: 72,
  });

  identity.token = secondConnection;
  assert.deepEqual((await read()).structuredContent?.values, {
    defaultRepository: "",
  });
  const separatePicker = await picker(true);
  assert.equal(separatePicker.structuredContent?.defaultRepository, undefined);
  assert.equal(
    separatePicker.structuredContent?.defaultRepositoryUnavailable,
    undefined,
  );

  identity.token = firstConnection;
  repositoryId = 84;
  assert.deepEqual((await read()).structuredContent?.values, {
    defaultRepository: "",
  });
  const replaced = await picker(true);
  assert.equal(replaced.structuredContent?.defaultRepository, undefined);
  assert.equal(replaced.structuredContent?.defaultRepositoryUnavailable, true);
  assert.equal(
    (await picker()).structuredContent?.defaultRepositoryUnavailable,
    undefined,
  );
  assert.equal(
    (
      await client.callTool({
        name: "list_workflow_runs",
        arguments: {
          owner: "Acme",
          repo: "pipeline",
          expectedRepositoryId: 72,
        },
      })
    ).isError,
    true,
  );
  assert(!calls.some((url) => url.includes("/actions/runs")));

  repositoryId = null;
  assert.deepEqual((await read()).structuredContent?.values, {
    defaultRepository: "",
  });
  const revoked = await picker(true);
  assert.equal(revoked.structuredContent?.defaultRepository, undefined);
  assert.equal(revoked.structuredContent?.defaultRepositoryUnavailable, true);
  assert.deepEqual(revoked.structuredContent?.repositories, []);
  assert.deepEqual((await update("")).structuredContent?.values, {
    defaultRepository: "",
  });
  assert.equal(
    (await picker(true)).structuredContent?.defaultRepositoryUnavailable,
    undefined,
  );
  assert.equal(store.getRepositoryPreference(firstConnection), undefined);

  repositoryId = 72;
  await update("Acme/pipeline");
  store.delete("connection", firstConnection);
  assert.equal((await read()).isError, true);
  assert.equal(store.getRepositoryPreference(firstConnection), undefined);
  assert.equal(store.setRepositoryPreference(firstConnection, null), false);
  store.set("connection", firstConnection, account, now() + 300);
  assert.equal(store.getRepositoryPreference(firstConnection), undefined);

  await update("Acme/pipeline");
  pagedDiscovery = true;
  const search = (query: string) =>
    client.callTool({
      name: "list_repositories",
      arguments: { query, includeDefault: true },
    });
  const firstPage = await picker();
  const initialIds = (
    firstPage.structuredContent?.repositories as { id: number }[]
  ).map(({ id }) => id);
  assert.equal(initialIds.length, 20);
  assert.ok(!initialIds.includes(900));

  for (const query of ["  Archived-Fixture  ", "ACME/ARCHIVED-FIXTURE"]) {
    const result = await search(query);
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent?.query, query.trim());
    assert.equal(result.structuredContent?.defaultRepository, undefined);
    assert.equal(
      result.structuredContent?.defaultRepositoryUnavailable,
      undefined,
    );
    assert.deepEqual(result.structuredContent?.repositories, [
      {
        owner: "Acme",
        name: "archived-fixture",
        id: 900,
        private: true,
        defaultBranch: "main",
        url: "https://github.com/Acme/archived-fixture",
      },
    ]);
  }

  const unrelatedSearch = await search("Other/archived-fixture");
  assert.deepEqual(unrelatedSearch.structuredContent?.repositories, []);
  assert.match(
    unrelatedSearch.content?.[0]?.type === "text"
      ? unrelatedSearch.content[0].text
      : "",
    /No connected repositories match/,
  );
  const beforeDenied = githubCalls;
  identity = undefined;
  assert.equal((await search("Acme/archived-fixture")).isError, true);
  assert.equal(githubCalls, beforeDenied);
});
