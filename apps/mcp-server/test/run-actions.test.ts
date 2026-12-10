import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  createSandboxRunActions,
  parseSandboxRunAllowlist,
  registerSandboxRunTools,
} from "../src/run-actions/index.ts";

const sha = "0123456789abcdef0123456789abcdef01234567";
const repo = { owner: "Acme", repo: "sandbox" };
const policy = {
  ...repo,
  repositoryId: 27,
  workflowId: 155,
  ref: "demo",
  headSha: sha,
  rerun: true as const,
  dispatch: { inputs: { suite: ["smoke"], fresh: [true, false] } },
};
const auth = {
  userId: 20,
  clientId: "legitimate-client",
  accessToken: "ghu_test_token",
};
const rerun = { ...repo, action: "rerun" as const, runId: 814, attempt: 2 };
const dispatch = {
  ...repo,
  action: "dispatch" as const,
  workflowId: policy.workflowId,
  ref: policy.ref,
  inputs: { suite: "smoke", fresh: true },
};

function provider() {
  const calls: { path: string; method: string; body: unknown }[] = [];
  const state = {
    attempt: rerun.attempt,
    revision: sha,
    actionsPermission: "write",
    userCanPush: true,
    originRepo: policy.repositoryId,
    dispatchStatus: 200,
    rerunStatus: 201,
  };
  const fetch = (async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.toLowerCase();
    const method = init?.method ?? "GET";
    calls.push({
      path,
      method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      `token ${auth.accessToken}`,
    );
    assert.equal(
      new Headers(init?.headers).get("X-GitHub-Api-Version"),
      "2026-03-10",
    );
    let response: Response;
    switch (`${method} ${path}`) {
      case "GET /user/installations":
        response = Response.json({
          installations: [
            {
              id: 11,
              account: { login: "Acme" },
              permissions: { actions: state.actionsPermission },
            },
          ],
          total_count: 1,
        });
        break;
      case "GET /user/installations/11/repositories":
        response = Response.json({
          repositories: [
            {
              id: policy.repositoryId,
              owner: { login: "Acme" },
              name: "sandbox",
            },
          ],
          total_count: 1,
        });
        break;
      case "GET /repos/acme/sandbox":
        response = Response.json({
          id: policy.repositoryId,
          permissions: { push: state.userCanPush },
        });
        break;
      case "GET /repos/acme/sandbox/actions/runs/814":
        response = Response.json({
          id: 814,
          workflow_id: policy.workflowId,
          status: "completed",
          run_attempt: state.attempt,
          head_sha: state.revision,
          head_branch: policy.ref,
          head_repository: { id: state.originRepo },
        });
        break;
      case "GET /repos/acme/sandbox/actions/workflows/155":
        response = Response.json({ id: policy.workflowId, state: "active" });
        break;
      case "GET /repos/acme/sandbox/commits/demo":
        response = Response.json({ sha: state.revision });
        break;
      case "POST /repos/acme/sandbox/actions/runs/814/rerun":
        response = new Response(null, { status: state.rerunStatus });
        break;
      case "POST /repos/acme/sandbox/actions/workflows/155/dispatches":
        response =
          state.dispatchStatus === 200
            ? Response.json({ workflow_run_id: 815 })
            : new Response(null, { status: state.dispatchStatus });
        break;
      default:
        assert.fail(`Unexpected GitHub request: ${method} ${path}`);
    }
    Object.defineProperty(response, "url", { value: url.href });
    return response;
  }) satisfies typeof globalThis.fetch;

  return {
    fetch,
    state,
    calls,
    writes: () => calls.filter(({ method }) => method === "POST"),
  };
}

function setup(context: TestContext) {
  let now = Date.now();
  const api = provider();
  const actions = createSandboxRunActions({
    databasePath: ":memory:",
    allowlist: parseSandboxRunAllowlist(JSON.stringify([policy])),
    fetch: api.fetch,
    now: () => now,
  });
  assert.ok(actions);
  context.after(() => actions.close());
  return {
    actions,
    ...api,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("disabled without a sandbox config; rejects off-target runs, arbitrary inputs and read-only accounts", async (context) => {
  assert.equal(
    createSandboxRunActions({
      allowlist: parseSandboxRunAllowlist(undefined),
      databasePath: ":memory:",
    }),
    undefined,
  );
  assert.throws(() =>
    parseSandboxRunAllowlist(JSON.stringify([policy, policy])),
  );
  const { actions, state, calls, writes } = setup(context);
  await assert.rejects(
    actions.prepare(auth, { ...rerun, repo: "production" }),
    /outside the configured sandbox/,
  );
  await assert.rejects(
    actions.prepare(auth, { ...dispatch, ref: "production" }),
    /not approved for sandbox dispatch/,
  );
  for (const inputs of [
    { ...dispatch.inputs, command: "arbitrary" },
    { ...dispatch.inputs, fresh: "true" },
    {},
  ]) {
    await assert.rejects(
      actions.prepare(auth, { ...dispatch, inputs }),
      /approved workflow input/,
    );
  }
  assert.deepEqual(calls, []);
  state.actionsPermission = "read";
  await assert.rejects(actions.prepare(auth, rerun), /not available/);
  state.actionsPermission = "write";
  state.userCanPush = false;
  await assert.rejects(actions.prepare(auth, rerun), /cannot run Actions/);
  state.userCanPush = true;
  state.originRepo = 875;
  await assert.rejects(
    actions.prepare(auth, rerun),
    /original run does not match/,
  );
  assert.deepEqual(writes(), []);
});

test("approval belongs to one OAuth user and client, expires, and posts canonical inputs only once", async (context) => {
  const { actions, writes, advance } = setup(context);
  const expired = await actions.prepare(auth, dispatch);
  advance(120_001);
  await assert.rejects(actions.confirm(auth, expired.approvalToken), /expired/);
  const { approvalToken, preview } = await actions.prepare(auth, dispatch);
  assert.deepEqual(
    Object.keys(
      preview.target.action === "dispatch" ? preview.target.inputs : {},
    ),
    ["fresh", "suite"],
  );
  assert.equal(preview.target.headSha, sha);
  assert.deepEqual(writes(), []);
  await assert.rejects(
    actions.confirm({ ...auth, userId: 21 }, approvalToken),
    /different GitHub connection/,
  );
  await assert.rejects(
    actions.confirm({ ...auth, clientId: "unrelated-client" }, approvalToken),
    /different GitHub connection/,
  );

  const results = await Promise.allSettled([
    actions.confirm(auth, approvalToken),
    actions.confirm(auth, approvalToken),
  ]);
  assert.equal(results[1]?.status, "rejected");
  const delivered = results[0];
  assert.ok(delivered?.status === "fulfilled");
  assert.equal(delivered.value.status, "accepted");
  assert.equal(delivered.value.runId, 815);
  assert.deepEqual(writes(), [
    {
      method: "POST",
      path: "/repos/acme/sandbox/actions/workflows/155/dispatches",
      body: { ref: "demo", inputs: { fresh: true, suite: "smoke" } },
    },
  ]);
});

test("approval expiring during verification cannot start a provider action", async (context) => {
  const { actions, writes, advance } = setup(context);
  const { approvalToken } = await actions.prepare(auth, dispatch);
  const confirmation = actions.confirm(auth, approvalToken);
  advance(120_001);
  await assert.rejects(confirmation, /expired during provider verification/);
  assert.deepEqual(writes(), []);
});

test("rejects attempts and dispatch refs that move between review and confirmation", async (context) => {
  const { actions, state, writes } = setup(context);
  const reviewed = await actions.prepare(auth, rerun);
  state.attempt += 1;
  await assert.rejects(
    actions.confirm(auth, reviewed.approvalToken),
    /no longer the latest completed attempt/,
  );
  const dispatchReview = await actions.prepare(auth, dispatch);
  state.revision = "b".repeat(40);
  await assert.rejects(
    actions.confirm(auth, dispatchReview.approvalToken),
    /no longer points to the reviewed/,
  );
  assert.deepEqual(writes(), []);
});

test("different approvals cannot race a rerun, even when the provider delivery state is unknown", async (context) => {
  const { actions, state, writes } = setup(context);
  const first = await actions.prepare(auth, rerun);
  const second = await actions.prepare(auth, rerun);
  state.rerunStatus = 503;
  const results = await Promise.allSettled([
    actions.confirm(auth, first.approvalToken),
    actions.confirm(auth, second.approvalToken),
  ]);
  const receipt = results.find(({ status }) => status === "fulfilled")?.value;
  assert.equal(receipt?.status, "unknown");
  assert.equal(receipt?.githubStatus, 503);
  assert.equal(receipt?.runId, rerun.runId);
  assert.equal(writes().length, 1);
  assert.equal(writes()[0]?.path, "/repos/acme/sandbox/actions/runs/814/rerun");
  assert.deepEqual(writes()[0]?.body, { enable_debug_logging: false });
});

test("the MCP confirmation tool is widget-only and read scopes never issue approvals", async (context) => {
  const { actions, writes, calls } = setup(context);
  const mcp = new McpServer({ name: "sandbox-actions-test", version: "1.0.0" });
  registerSandboxRunTools(mcp, {
    actions,
    authorize: async () => auth,
    resourceMetadataUrl:
      "https://daggler.test/.well-known/oauth-protected-resource/mcp",
    workflowResourceUri: "ui://daggler/workflow.html",
  });
  let scopes = ["ci:read"];
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const send = clientTransport.send.bind(clientTransport);
  clientTransport.send = (payload, options) =>
    send(payload, {
      ...options,
      authInfo: { token: "oauth-test", clientId: auth.clientId, scopes },
    });
  const client = new Client({ name: "sandbox-test-client", version: "1.0.0" });
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(() => client.close());
  context.after(() => mcp.close());
  const { tools } = await client.listTools();
  const prepareSchema = tools.find(
    ({ name }) => name === "prepare_run_action",
  )?.inputSchema;
  assert.equal(prepareSchema?.type, "object");
  assert.ok(prepareSchema.properties?.action);
  assert.ok(prepareSchema.properties?.runId);
  assert.ok(prepareSchema.properties?.ref);
  const confirm = tools.find(({ name }) => name === "confirm_run_action");
  assert.equal(confirm?.annotations?.readOnlyHint, false);
  assert.deepEqual(confirm?._meta?.ui, {
    resourceUri: "ui://daggler/workflow.html",
    visibility: ["app"],
  });

  const prepare = { name: "prepare_run_action", arguments: rerun };
  assert.equal((await client.callTool(prepare)).isError, true);
  assert.deepEqual(calls, []);
  scopes = ["ci:run"];
  const review = await client.callTool(prepare);
  const approvalToken = review._meta?.approvalToken;
  assert.equal(typeof approvalToken, "string");
  assert.ok(
    !JSON.stringify(review.structuredContent).includes(String(approvalToken)),
  );
  assert.ok(!JSON.stringify(review.content).includes(String(approvalToken)));
  assert.deepEqual(writes(), []);
  const receipt = await client.callTool({
    name: "confirm_run_action",
    arguments: { approvalToken },
  });
  assert.equal(receipt.structuredContent?.status, "accepted");
  assert.equal(writes().length, 1);
});

test("only the current allowed sandbox attempt offers review controls; discovery is read-only", async (context) => {
  const { actions, state, writes } = setup(context);
  const run = {
    id: 814,
    name: "CI",
    attempt: 2,
    branch: "demo",
    headSha: sha,
    status: "completed",
    conclusion: "failure",
    startedAt: null,
    updatedAt: "",
    url: "",
  };
  assert.deepEqual(await actions.controlsForRun(auth, repo, run), {
    rerun: true,
    dispatch: { workflowId: 155, ref: "demo", choices: policy.dispatch.inputs },
  });
  state.attempt++;
  assert.equal(await actions.controlsForRun(auth, repo, run), undefined);
  assert.deepEqual(writes(), []);
});
