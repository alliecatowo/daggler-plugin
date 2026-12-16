import assert from "node:assert/strict";
import type { PublishReceipt } from "@daggler/ci-contracts";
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

const publishBranch = "daggler/publish/469720a8-ead5-4e45-b2bb-603543793b1c-1";
const publishedSha = "e".repeat(40);
const publishPath = ".github/workflows/ci.yml";
const publication: PublishReceipt = {
  kind: "github-publish-receipt",
  approvalId: "c54fd06b-89b1-4cbb-8418-846b68bcad7f",
  target: {
    ...repo,
    repositoryId: policy.repositoryId,
    path: publishPath,
    baseBranch: policy.ref,
    baseSha: sha,
    branch: publishBranch,
    draftId: "469720a8-ead5-4e45-b2bb-603543793b1c",
    revision: 1,
  },
  status: "published",
  dispatchEligible: true,
  commitSha: publishedSha,
  url: "https://github.com/Acme/sandbox/tree/" + publishBranch,
};
const publishedDispatch = {
  ...dispatch,
  ref: publishBranch,
  publicationApprovalId: publication.approvalId,
};

function provider(repoName = repo.repo) {
  const calls: { path: string; method: string; body: unknown }[] = [];
  const state = {
    attempt: rerun.attempt,
    revision: sha,
    actionsPermission: "write",
    userCanPush: true,
    originRepo: policy.repositoryId,
    dispatchStatus: 200,
    rerunStatus: 201,
    rerunJobRunId: rerun.runId,
    rerunJobSha: sha,
    rerunJobConclusion: "failure",

    publishedRefSha: publishedSha,
    publishedRunSha: publishedSha,
    publishedRunAttempt: 1,
    publishedTag: false,
    sameNameTag: false,
    dispatchedRef: undefined as string | undefined,
    manualSource: `name: CI
on:
  workflow_dispatch:
    inputs:
      profile:
        type: choice
        options: [smoke, full]
        default: smoke
      fresh:
        type: boolean
        default: false
      repeat:
        type: number
        required: true
      note:
        type: string
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: echo ready
`,
    private: true,
  };
  const fetch = (async (input, init) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname).toLowerCase();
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
    const providerPath = path.replace(
      `/repos/acme/${repoName.toLowerCase()}`,
      "/repos/acme/sandbox",
    );
    switch (`${method} ${providerPath}`) {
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
              name: repoName,
            },
          ],
          total_count: 1,
        });
        break;
      case "GET /repos/acme/sandbox":
        response = Response.json({
          id: policy.repositoryId,
          permissions: { push: state.userCanPush },
          private: state.private,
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
          repository: { id: policy.repositoryId },
        });
        break;
      case "GET /repos/acme/sandbox/actions/workflows/155":
        response = Response.json({
          id: policy.workflowId,
          state: "active",
          path: publishPath,
        });
        break;
      case "GET /repos/acme/sandbox/git/ref/heads/demo":
        response = Response.json({
          ref: "refs/heads/demo",
          object: { type: "commit", sha: state.revision },
        });
        break;
      case "GET /repos/acme/sandbox/git/ref/tags/demo":
        response = state.sameNameTag
          ? Response.json({
              ref: "refs/tags/demo",
              object: { type: "commit", sha: state.revision },
            })
          : new Response(null, { status: 404 });
        break;
      case "GET /repos/acme/sandbox/contents/.github/workflows/ci.yml":
        assert.equal(url.searchParams.get("ref"), state.revision);
        response = Response.json({
          path: ".github/workflows/ci.yml",
          type: "file",
          encoding: "base64",
          content: Buffer.from(state.manualSource).toString("base64"),
          size: Buffer.byteLength(state.manualSource),
        });
        break;
      case `GET /repos/acme/sandbox/git/ref/tags/${publishBranch}`:
        response = state.publishedTag
          ? Response.json({ ref: "refs/tags/" + publishBranch })
          : new Response(null, { status: 404 });
        break;
      case `GET /repos/acme/sandbox/git/ref/heads/${publishBranch}`:
        response = Response.json({
          ref: "refs/heads/" + publishBranch,
          object: { type: "commit", sha: state.publishedRefSha },
        });
        break;
      case "GET /repos/acme/sandbox/actions/runs/815/attempts/1":
        response = Response.json({
          id: 815,
          run_attempt: state.publishedRunAttempt,
          event: "workflow_dispatch",
          repository: { id: policy.repositoryId },
          head_repository: { id: state.originRepo },
          workflow_id: policy.workflowId,
          head_branch: state.dispatchedRef ?? publishBranch,
          head_sha: state.publishedRunSha,
        });
        break;
      case "GET /repos/acme/sandbox/commits/demo":
        response = Response.json({ sha: state.revision });
        break;
      case "GET /repos/acme/sandbox/actions/runs/814/attempts/2/jobs":
        response = Response.json({
          total_count: 1,
          jobs: [
            {
              id: 123,
              name: "Unit tests (node 24)",
              run_id: state.rerunJobRunId,
              head_sha: state.rerunJobSha,
              status: "completed",
              conclusion: state.rerunJobConclusion,
            },
          ],
        });
        break;
      case "POST /repos/acme/sandbox/actions/jobs/123/rerun":
        response = new Response(null, { status: state.rerunStatus });
        break;
      case "POST /repos/acme/sandbox/actions/runs/814/rerun":
        response = new Response(null, { status: state.rerunStatus });
        break;
      case "POST /repos/acme/sandbox/actions/workflows/155/dispatches":
        state.dispatchedRef = JSON.parse(String(init?.body)).ref;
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

test("published dispatch requires an owned exact receipt and independent approval", async (context) => {
  const api = provider();
  let confirmedReceipt = publication;
  const actions = createSandboxRunActions({
    databasePath: ":memory:",
    allowlist: parseSandboxRunAllowlist(
      JSON.stringify([
        {
          ...policy,
          dispatch: { ...policy.dispatch, published: { path: publishPath } },
        },
      ]),
    ),
    fetch: api.fetch,
    publicationReceipt: (id, userId) =>
      userId === auth.userId && id === publication.approvalId
        ? confirmedReceipt
        : undefined,
  });
  assert.ok(actions);
  context.after(() => actions.close());
  assert.equal(
    actions.publishedDispatchControls(publication)?.ref,
    publishBranch,
  );
  await assert.rejects(
    actions.prepare({ ...auth, userId: 21 }, publishedDispatch),
    /no matching confirmed publication/,
  );
  await assert.rejects(
    actions.prepare(auth, { ...dispatch, ref: publishBranch }),
    /confirmed publication receipt/,
  );
  await assert.rejects(
    actions.prepare(auth, {
      ...publishedDispatch,
      ref: publishBranch + "-other",
    }),
    /no matching confirmed publication/,
  );
  await assert.rejects(
    actions.prepare(auth, { ...publishedDispatch, workflowId: 11 }),
    /does not match the published/,
  );
  confirmedReceipt = { ...publication, status: "unknown" };
  await assert.rejects(
    actions.prepare(auth, publishedDispatch),
    /not approved/,
  );
  confirmedReceipt = publication;
  api.state.publishedTag = true;
  await assert.rejects(
    actions.prepare(auth, publishedDispatch),
    /also identifies a tag/,
  );
  api.state.publishedTag = false;
  assert.deepEqual(api.writes(), []);

  const stale = await actions.prepare(auth, publishedDispatch);
  assert.equal(stale.preview.target.headSha, publishedSha);
  api.state.publishedRefSha = sha;
  await assert.rejects(
    actions.confirm(auth, stale.approvalToken),
    /no longer points/,
  );
  assert.deepEqual(api.writes(), []);
  api.state.publishedRefSha = publishedSha;

  // GitHub accepted a dispatch but returned an old-commit run. Give no proof link.
  const wrongRun = await actions.prepare(auth, publishedDispatch);
  api.state.publishedRunSha = sha;
  const unknown = await actions.confirm(auth, wrongRun.approvalToken);
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.runId, null);
  assert.equal(unknown.attempt, undefined);
  await assert.rejects(
    actions.confirm(auth, wrongRun.approvalToken),
    /expired|used/,
  );
  assert.equal(api.writes().length, 1);
  api.state.publishedRunSha = publishedSha;

  const current = await actions.prepare(auth, publishedDispatch);
  const receipt = await actions.confirm(auth, current.approvalToken);
  assert.equal(receipt.status, "accepted");
  assert.equal(receipt.runId, 815);
  assert.equal(receipt.attempt, 1);
  assert.match(receipt.url, /815\/attempts\/1$/);
  assert.deepEqual(api.writes().at(-1)?.body, {
    ref: publishBranch,
    inputs: { suite: "smoke", fresh: true },
  });
});

test("preserves configured dispatch limits and rejects read-only or fork reruns", async (context) => {
  assert.throws(() =>
    parseSandboxRunAllowlist(JSON.stringify([policy, policy])),
  );
  const { actions, state, calls, writes } = setup(context);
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
    /could not verify the original run/,
  );
  assert.deepEqual(writes(), []);
});

test("repository workflow dispatch requires matching source, ref, path and provider permission", async (context) => {
  const { actions, state, writes } = setup(context);
  const origin = {
    ...repo,
    expectedRepositoryId: policy.repositoryId,
    workflowId: policy.workflowId,
    ref: "refs/heads/demo",
    headSha: sha,
    path: publishPath,
  };
  assert.equal(
    await actions.controlsForWorkflow(auth, origin, "on: push"),
    undefined,
  );
  assert.equal(
    await actions.controlsForWorkflow(
      auth,
      { ...origin, headSha: publishedSha },
      "on: workflow_dispatch",
    ),
    undefined,
  );
  assert.equal(
    await actions.controlsForWorkflow(
      auth,
      { ...origin, expectedRepositoryId: 999 },
      "on: workflow_dispatch",
    ),
    undefined,
  );
  assert.deepEqual(
    await actions.controlsForWorkflow(
      auth,
      origin,
      "on: [push, workflow_dispatch]",
    ),
    {
      workflowId: policy.workflowId,
      ref: policy.ref,
      choices: policy.dispatch.inputs,
    },
  );
  await assert.rejects(
    actions.controlsForWorkflow(
      auth,
      { ...origin, path: ".github/workflows/other.yml" },
      "on: workflow_dispatch",
    ),
    /different workflow path/,
  );
  state.userCanPush = false;
  await assert.rejects(
    actions.controlsForWorkflow(auth, origin, "on: workflow_dispatch"),
    /cannot run Actions/,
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
  const prepareTool = tools.find(({ name }) => name === "prepare_run_action");
  assert.ok(prepareTool);
  assert.match(prepareTool.description ?? "", /rerun or manual dispatch/);
  assert.match(prepareTool.description ?? "", /does not start a run/);
  assert.deepEqual(prepareTool.annotations, {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  });
  assert.deepEqual(prepareTool._meta?.securitySchemes, [
    { type: "oauth2", scopes: ["ci:run"] },
  ]);
  const prepareSchema = prepareTool.inputSchema;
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

  const prepare = { name: prepareTool.name, arguments: rerun };
  assert.equal((await client.callTool(prepare)).isError, true);
  assert.deepEqual(calls, []);
  scopes = ["ci:run"];
  const dispatchReview = await client.callTool({
    name: prepareTool.name,
    arguments: dispatch,
  });
  assert.equal(
    dispatchReview.structuredContent?.kind,
    "github-run-action-preview",
  );
  assert.deepEqual(dispatchReview.structuredContent?.target, {
    ...dispatch,
    owner: "acme",
    repositoryId: policy.repositoryId,
    headSha: sha,
  });
  const review = await client.callTool(prepare);
  assert.equal(review.structuredContent?.kind, "github-run-action-preview");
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

test("rerun a selected exact failed job using the job endpoint and one-use approval", async (context) => {
  const { actions, state, writes } = setup(context);
  const request = { ...rerun, jobId: 123 };
  await assert.rejects(
    actions.prepare(auth, { ...request, jobId: 456 }),
    /did not verify a failed job/,
  );
  state.rerunJobRunId++;
  await assert.rejects(
    actions.prepare(auth, request),
    /did not verify a failed job/,
  );
  state.rerunJobRunId = rerun.runId;
  state.rerunJobConclusion = "success";
  await assert.rejects(
    actions.prepare(auth, request),
    /did not verify a failed job/,
  );
  state.rerunJobConclusion = "failure";

  const stale = await actions.prepare(auth, request);
  state.rerunJobSha = publishedSha;
  await assert.rejects(
    actions.confirm(auth, stale.approvalToken),
    /did not verify a failed job/,
  );
  assert.deepEqual(writes(), []);
  state.rerunJobSha = sha;
  const approved = await actions.prepare(auth, request);
  assert.equal(approved.preview.target.action, "rerun");
  assert.deepEqual(approved.preview.target.job, {
    id: 123,
    name: "Unit tests (node 24)",
  });
  const result = await actions.confirm(auth, approved.approvalToken);
  assert.equal(result.status, "accepted");
  assert.match(result.message, /selected job and its dependent jobs/);
  assert.deepEqual(
    writes().map(({ path }) => path),
    ["/repos/acme/sandbox/actions/jobs/123/rerun"],
  );
  await assert.rejects(
    actions.confirm(auth, approved.approvalToken),
    /expired|used/,
  );
});

test("ordinary repository reruns require live permission and the exact failed job without an allowlist", async (context) => {
  const api = provider("ordinary-ci");
  const actions = createSandboxRunActions({
    databasePath: ":memory:",
    allowlist: [],
    fetch: api.fetch,
  });
  context.after(() => actions.close());
  const request = { ...rerun, repo: "ordinary-ci", jobId: 123 };

  api.state.actionsPermission = "read";
  await assert.rejects(actions.prepare(auth, request), /not available/);
  api.state.actionsPermission = "write";
  api.state.userCanPush = false;
  await assert.rejects(actions.prepare(auth, request), /cannot run Actions/);
  api.state.userCanPush = true;
  await assert.rejects(
    actions.prepare(auth, { ...request, jobId: 456 }),
    /did not verify a failed job/,
  );

  const stale = await actions.prepare(auth, request);
  api.state.attempt++;
  await assert.rejects(
    actions.confirm(auth, stale.approvalToken),
    /no longer the latest/,
  );
  api.state.attempt--;
  const lostWrite = await actions.prepare(auth, request);
  api.state.userCanPush = false;
  await assert.rejects(
    actions.confirm(auth, lostWrite.approvalToken),
    /cannot run Actions/,
  );
  api.state.userCanPush = true;
  const approved = await actions.prepare(auth, request);
  assert.deepEqual(api.writes(), []);
  assert.equal(approved.preview.target.headSha, sha);
  assert.equal(
    (await actions.confirm(auth, approved.approvalToken)).status,
    "accepted",
  );
  assert.deepEqual(
    api.writes().map(({ path }) => path),
    ["/repos/acme/ordinary-ci/actions/jobs/123/rerun"],
  );
});

test("ordinary workflow dispatch rechecks a declared branch, inputs, and commit before posting", async (context) => {
  const api = provider("ordinary-ci");
  const actions = createSandboxRunActions({
    databasePath: ":memory:",
    allowlist: [],
    fetch: api.fetch,
  });
  context.after(() => actions.close());
  const request = {
    ...dispatch,
    repo: "ordinary-ci",
    ref: "refs/heads/demo",
    inputs: { profile: "full", fresh: true, repeat: 2, note: "reviewed" },
  };
  await assert.rejects(
    actions.prepare(auth, { ...request, inputs: { invented: "argument" } }),
    /not declared/,
  );
  await assert.rejects(
    actions.prepare(auth, { ...request, inputs: { repeat: "2" } }),
    /declared type/,
  );
  await assert.rejects(
    actions.prepare(auth, { ...request, inputs: {} }),
    /required workflow input/,
  );
  api.state.sameNameTag = true;
  await assert.rejects(
    actions.prepare(auth, request),
    /branch and a tag share/,
  );
  api.state.sameNameTag = false;

  const before = await actions.prepare(auth, request);
  api.state.revision = "b".repeat(40);
  await assert.rejects(
    actions.confirm(auth, before.approvalToken),
    /target changed after review/,
  );
  api.state.revision = sha;

  const approval = await actions.prepare(auth, request);
  assert.equal(approval.preview.target.action, "dispatch");
  assert.deepEqual(approval.preview.target.inputs, request.inputs);
  assert.equal(approval.preview.target.ref, "refs/heads/demo");
  assert.equal(approval.preview.target.headSha, sha);
  assert.deepEqual(api.writes(), []);

  api.state.publishedRunSha = sha;
  const receipt = await actions.confirm(auth, approval.approvalToken);
  assert.equal(receipt.status, "accepted");
  assert.equal(receipt.attempt, 1);
  assert.equal(receipt.runId, 815);
  assert.deepEqual(
    api.writes().map(({ path, body }) => [path, body]),
    [
      [
        "/repos/acme/ordinary-ci/actions/workflows/155/dispatches",
        { ref: "demo", inputs: request.inputs },
      ],
    ],
  );

  api.state.dispatchStatus = 204;
  const accepted = await actions.prepare(auth, request);
  const unverified = await actions.confirm(auth, accepted.approvalToken);
  assert.equal(unverified.status, "accepted");
  assert.equal(unverified.runId, null);
  assert.equal(unverified.attempt, undefined);
  assert.match(unverified.message, /Match the resulting run and commit/);
});
