import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createDagglerAuth } from "../src/auth/index.ts";
import { digest } from "../src/auth/storage.ts";
import { createHttpServer } from "../src/http.ts";
import { ReviewerSessions } from "../src/reviewer.ts";
import { WorkflowDraftStore } from "../src/drafts/store.ts";

test("reviewer PKCE sessions only see the synthetic run and their own expiring private drafts", async (t) => {
  const password = randomBytes(32).toString("base64url");
  const origin = "https://daggler.example",
    resource = origin + "/mcp";
  const auth = createDagglerAuth({
    origin,
    clientId: "test",
    clientSecret: "test",
    databasePath: ":memory:",
    encryptionKey: randomBytes(32),
    reviewerPasswordHash: digest(password),
    request: async () => {
      throw Error("unexpected upstream OAuth");
    },
  });
  const live = new WorkflowDraftStore(":memory:");
  const server = createHttpServer({ auth, drafts: live });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const local = "http://127.0.0.1:" + address.port;
  const network = globalThis.fetch;
  const outbound: string[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin !== local) {
        outbound.push(url.origin);
        throw Error("unexpected external fetch");
      }
      return network(input, init);
    },
  );
  const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
  const registration = await fetch(local + "/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
    }),
  });
  const { client_id } = await registration.json();
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.all(clients.map((c) => c.close()));
    server.close();
    auth.close();
    live.close();
  });
  async function login(secret: string) {
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      client_id,
      redirect_uri: redirect,
      response_type: "code",
      code_challenge: digest(verifier),
      code_challenge_method: "S256",
      resource,
      scope: "ci:read",
    });
    const page = await fetch(local + "/authorize?" + query);
    const cookie = page.headers.getSetCookie()[0].split(";")[0];
    const state = /name="state" type="hidden" value="([^"]+)"/.exec(
      await page.text(),
    )![1];
    const consent = await fetch(local + "/oauth/consent", {
      method: "POST",
      redirect: "manual",
      headers: { cookie },
      body: new URLSearchParams({
        state,
        action: "reviewer",
        username: "daggler-reviewer",
        password: secret,
      }),
    });
    if (secret !== password) {
      assert.equal(consent.status, 403);
      return;
    }
    assert.equal(consent.status, 303);
    const code = new URL(consent.headers.get("location")!).searchParams.get(
      "code",
    )!;
    const token = await fetch(local + "/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id,
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirect,
        resource,
      }),
    }).then((r) => r.json());
    assert.equal(token.scope, "ci:read");
    const info = await auth.verifyAccessToken(token.access_token);
    assert.equal(await auth.githubIdentity(info), undefined);
    assert.equal(await auth.githubSubscriptionGrant(info), undefined);
    return token.access_token as string;
  }
  async function connect(token?: string) {
    const client = new Client({ name: "reviewer-test", version: "1" });
    clients.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(local + "/mcp"), {
        requestInit: {
          headers: token ? { Authorization: "Bearer " + token } : {},
        },
      }),
    );
    return client;
  }
  await login("incorrect");
  const anonymous = await connect(),
    demo = await connect(await login(password)),
    other = await connect(await login(password));
  const call = (name: string, args: Record<string, unknown> = {}) =>
    demo.callTool({ name, arguments: args });
  assert.equal(
    (await anonymous.callTool({ name: "list_repositories", arguments: {} }))
      .isError,
    true,
  );
  const { tools } = await demo.listTools();
  const home = tools.find(
    ({ name }) => name === "open_github_actions_workflow_home",
  );
  const edit = tools.find(({ name }) => name === "apply_workflow_edit");
  assert.ok(home && edit);
  assert.equal(home.annotations?.readOnlyHint, true);
  assert.equal(edit.annotations?.destructiveHint, true);
  assert.equal(
    (await call(home.name)).structuredContent?.kind,
    "workspace-home",
  );
  assert.match(
    JSON.stringify((await call("list_repositories")).structuredContent),
    /sample-pipeline/,
  );
  const target = {
    owner: "daggler-review-fixture",
    repo: "sample-pipeline",
    runId: 147,
    attempt: 1,
  };
  assert.match(
    JSON.stringify(
      (
        await call("list_workflow_runs", {
          owner: target.owner,
          repo: target.repo,
        })
      ).structuredContent,
    ),
    /Sample CI/,
  );
  const details = await call("get_workflow_run", target);
  assert.match(JSON.stringify(details.structuredContent), /Check fixture/);
  assert.match(
    JSON.stringify(
      (
        await call("get_failed_job_log", {
          ...target,
          jobId: 999,
          stepNumber: 1,
        })
      ).structuredContent,
    ),
    /Check fixture exited/,
  );
  const opened = await call("open_run_workflow", target);
  const originData = opened.structuredContent?.origin as Record<
    string,
    unknown
  >;
  assert.ok(originData);
  const draft = await call("create_run_workflow_draft", originData);
  const draftId = draft.structuredContent?.draftId;
  assert.equal(typeof draftId, "string");
  assert.equal(
    (
      await call(edit.name, {
        draftId,
        expectedRevision: 0,
        operationId: randomUUID(),
        commands: [
          { type: "step.setRun", jobId: "test", index: 0, run: "exit 0" },
        ],
      })
    ).structuredContent?.revision,
    1,
  );
  const args = { draftId, expectedRevision: 1 };
  assert.match(
    String((await call("preview_workflow_diff", args))._meta?.diff),
    /exit 0/,
  );
  assert.equal(
    (await other.callTool({ name: "preview_workflow_diff", arguments: args }))
      ._meta?.code,
    "NOT_FOUND",
  );
  assert.equal(
    (
      await anonymous.callTool({
        name: "preview_workflow_diff",
        arguments: args,
      })
    ).isError,
    true,
  );
  assert.equal(
    (await call("get_workflow_run", { ...target, repo: "outside-fixture" }))
      .isError,
    true,
  );
  assert.equal(live.get("fixture-only", String(draftId)), undefined);
  const realDraft = live.create(
    7,
    ".github/workflows/private.yml",
    "name: Private\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo private\n",
  );
  assert.ok(realDraft);
  assert.equal(
    (
      await call("preview_workflow_diff", {
        draftId: realDraft.id,
        expectedRevision: 0,
      })
    )._meta?.code,
    "NOT_FOUND",
  );
  const names = tools.map((tool) => tool.name);
  assert.ok(
    !names.some((name) =>
      /^publish|prepare_run_action|dispatch|rerun|hotel/.test(name),
    ),
  );
  assert.equal((await call("get_workflow_run", {})).isError, true);
  assert.equal(
    (await call("preview_workflow_diff", args)).structuredContent?.revision,
    1,
  );
  assert.deepEqual(outbound, []);
});

test("demo databases close after one hour", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sessions = new ReviewerSessions();
  try {
    const first = sessions.get("session");
    assert.equal(sessions.get("session"), first);
    t.mock.timers.tick(3600000);
    assert.throws(() => first.get("fixture-only", randomUUID()));
    assert.notEqual(sessions.get("session"), first);
  } finally {
    sessions.close();
  }
});
