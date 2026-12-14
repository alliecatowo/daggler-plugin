import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { GitHubActions } from "../src/github/client.ts";
import {
  checkedLogUrl,
  logExcerpt,
  MAX_LOG_BYTES,
  readLog,
} from "../src/github/logs.ts";

import { registerGitHubTools } from "../src/github/tools.ts";

const target = { owner: "Acme", repo: "pipeline", runId: 147, attempt: 2 };
const prefix = "/repos/Acme/pipeline";
const sha = "0123456789abcdef0123456789abcdef01234567";
const githubToken = "ghu_abcdefghijklmnopqrstuvwxyz";
const signedUrl =
  "https://logs.blob.core.windows.net/workflow/job?sig=a-signature";

test("lists open pull request numbers for the selected repository", async () => {
  const { client, requests } = setup((url) => {
    if (url.pathname !== prefix + "/pulls") return;
    assert.equal(url.searchParams.get("state"), "open");
    assert.equal(url.searchParams.get("page"), "2");
    assert.equal(url.searchParams.get("per_page"), "20");
    return Response.json([{ number: 42, title: "Test workflow" }], {
      headers: {
        link: '<https://api.github.com/repos/Acme/pipeline/pulls?page=3>; rel="next"',
      },
    });
  });

  const result = await client.listPullRequests({
    owner: "Acme",
    repo: "pipeline",
    expectedRepositoryId: 77,
    page: 2,
  });
  assert.deepEqual(result.pullRequests, [
    { number: 42, title: "Test workflow" },
  ]);
  assert.equal(result.hasNextPage, true);
  assert.equal(requests.filter((path) => path === prefix + "/pulls").length, 1);
  await assert.rejects(
    client.listPullRequests({
      owner: "Acme",
      repo: "pipeline",
      expectedRepositoryId: 78,
      page: 1,
    }),
    /selected repository has changed/,
  );
  assert.equal(requests.filter((path) => path === prefix + "/pulls").length, 1);
});
const job = {
  id: 999,
  name: "Test",
  status: "completed",
  conclusion: "failure",
  started_at: "2026-12-01T00:00:00Z",
  completed_at: "2026-12-01T00:10:00Z",
  steps: [
    {
      number: 2,
      name: "Run tests",
      status: "completed",
      conclusion: "failure",
    },
  ],
};
const run = {
  id: 147,
  name: "CI",
  status: "completed",
  conclusion: "failure",
  run_attempt: 2,
  head_branch: "main",
  head_sha: sha,
  run_started_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:10:00Z",
  path: ".github/workflows/ci.yml@refs/heads/main",
};

function setup(
  fetchExtra?: (url: URL, init?: RequestInit) => Response | undefined,
) {
  const requests: string[] = [];
  function providerResponse(url: URL, init?: RequestInit) {
    const headers = new Headers(init?.headers);
    requests.push(url.pathname);
    if (url.hostname === "api.github.com") {
      assert.equal(headers.get("authorization"), `token ${githubToken}`);
      assert.equal(headers.get("x-github-api-version"), "2026-03-10");
      assert.equal(init?.redirect, "manual");
    } else {
      assert.equal(headers.has("authorization"), false);
      assert.equal(url.href, signedUrl);
      assert.equal(init?.redirect, "error");
    }

    const override = fetchExtra?.(url, init);
    if (override) return override;

    switch (url.pathname) {
      case "/user/installations":
        return Response.json({
          total_count: 2,
          installations: [
            {
              id: 11,
              suspended_at: null,
              permissions: { actions: "read" },
              account: { login: "Acme" },
            },
            {
              id: 12,
              suspended_at: "2026-12-01T00:00:00Z",
              permissions: { actions: "read" },
              account: { login: "Unrelated" },
            },
          ],
        });
      case "/user/installations/11/repositories":
        return Response.json({
          total_count: 1,
          repositories: [
            {
              id: 77,
              owner: { login: "Acme" },
              name: "pipeline",
              private: true,
              default_branch: "main",
            },
          ],
        });
      case `${prefix}/actions/runs`:
        return Response.json({ total_count: 1, workflow_runs: [run] });
      case `${prefix}/actions/runs/147/attempts/2`:
        return Response.json(run);
      case `${prefix}/actions/runs/147/attempts/2/jobs`:
        return Response.json({ total_count: 1, jobs: [job] });
      case `${prefix}/actions/jobs/999/logs`:
      case `${prefix}/actions/jobs/999/steps/2/logs`:
        return new Response(null, {
          status: 302,
          headers: { location: signedUrl },
        });
      case "/workflow/job":
        return new Response(
          `2026-12-01T00:00:00Z ##[error]An expected test failed\nMY_SECRET=hidden\nAuthorization: Bearer ${githubToken}\n`,
        );
      case `${prefix}/contents/.github%2Fworkflows%2Fci.yml`:
        assert.equal(url.searchParams.get("ref"), sha);
        return Response.json({
          type: "file",
          path: ".github/workflows/ci.yml",
          encoding: "base64",
          content: "bmFtZTogQ0kK",
          size: 9,
        });
      default:
        throw new Error(`Unexpected request to ${url.pathname}`);
    }
  }
  const fetch = (async (input, init) => {
    const url = new URL(String(input));
    const response = providerResponse(url, init);
    Object.defineProperty(response, "url", { value: url.href });
    return response;
  }) satisfies typeof globalThis.fetch;
  return { client: new GitHubActions(githubToken, { fetch }), requests, fetch };
}

test("lists only app installation repositories and denies unauthorized repos before requesting runs", async () => {
  const { client, requests } = setup();
  assert.deepEqual(await client.listRepositories(10), [
    {
      id: 77,
      owner: "Acme",
      name: "pipeline",
      private: true,
      defaultBranch: "main",
      url: "https://github.com/Acme/pipeline",
    },
  ]);
  await assert.rejects(
    client.listRuns({ owner: "Acme", repo: "forbidden", page: 1 }),
    /not available/,
  );
  await assert.rejects(
    client.listRuns({ owner: "Unrelated", repo: "pipeline", page: 1 }),
    /not available/,
  );
  assert.ok(!requests.some((path) => path.includes("/actions/")));
  assert.ok(!requests.includes("/user/installations/12/repositories"));
});

test("discovers repository workflows independently of run history and verifies repository identity", async () => {
  const dormant = {
    id: 45,
    name: "Nightly",
    path: ".github/workflows/nightly.yml",
    state: "disabled_manually",
  };
  const { client, requests } = setup((url) => {
    if (url.pathname !== prefix + "/actions/workflows") return;
    assert.equal(url.searchParams.get("page"), "2");
    assert.equal(url.searchParams.get("per_page"), "20");
    return Response.json(
      { total_count: 41, workflows: [dormant] },
      {
        headers: {
          link: '<https://api.github.com/example?page=3>; rel="next"',
        },
      },
    );
  });
  await assert.rejects(
    client.listWorkflows({ ...target, page: 1, expectedRepositoryId: 99 }),
    /repository has changed/,
  );
  await assert.rejects(
    client.listWorkflows({ ...target, repo: "uninstalled", page: 1 }),
    /not available/,
  );
  assert.ok(!requests.includes(prefix + "/actions/workflows"));
  const view = await client.listWorkflows({
    ...target,
    expectedRepositoryId: 77,
    page: 2,
  });
  assert.deepEqual(view.workflows, [dormant]);
  assert.equal(view.hasNextPage, true);
  assert.equal(view.total, 41);
  assert.ok(!requests.includes(prefix + "/actions/runs"));
});

test("passes workflow, status and branch to GitHub, then verifies PR associations on each provider page", async () => {
  const association = (number: number, repoId: number) => ({
    number,
    base: { repo: { id: repoId } },
  });
  const otherRuns = [
    { ...run, id: 10, pull_requests: [] }, // all fixtures deliberately share a branch and commit
    { ...run, id: 11, pull_requests: [association(8, 77)] },
    { ...run, id: 12, pull_requests: [association(7, 21)] },
  ];
  const { client, requests } = setup((url) => {
    if (url.pathname !== prefix + "/actions/workflows/34/runs") return;
    assert.equal(url.searchParams.get("branch"), "main");
    assert.equal(url.searchParams.get("status"), "failure");
    const first = url.searchParams.get("page") === "1";
    return Response.json(
      {
        total_count: 41,
        workflow_runs: first
          ? otherRuns
          : [...otherRuns, { ...run, pull_requests: [association(7, 77)] }],
      },
      first
        ? {
            headers: {
              link: '<https://api.github.com/example?page=2>; rel="next"',
            },
          }
        : {},
    );
  });
  const scope = {
    ...target,
    expectedRepositoryId: 77,
    branch: "main",
    status: "failure" as const,
    pullRequestNumber: 7,
    workflowId: 34,
  };
  const page = await client.listRuns({ ...scope, page: 1 });
  assert.deepEqual(page.runs, []);
  assert.equal(page.total, null);
  assert.equal(page.hasNextPage, true);
  const next = await client.listRuns({ ...scope, page: 2 });
  assert.deepEqual(
    next.runs.map((r) => [r.id, r.attempt]),
    [[147, 2]],
  );
  assert.equal(next.total, null);
  assert.equal(next.hasNextPage, false);
  assert.equal(next.expectedRepositoryId, 77);
  assert.ok(!requests.includes(prefix + "/actions/runs"));
});

test("matches run details and job outcomes to the requested attempt", async () => {
  const { client, requests } = setup();
  const { runs } = await client.listRuns({ ...target, page: 1 });
  assert.equal(runs[0]?.attempt, 2);
  assert.equal(runs[0]?.headSha, sha);
  const details = await client.getRunDetails(target);
  assert.deepEqual(details.run, runs[0]);
  assert.equal(details.jobs[0]?.conclusion, "failure");
  assert.equal(details.jobs[0]?.steps[0]?.number, 2);
  assert.equal(details.jobsTruncated, false);
  assert.ok(requests.includes(`${prefix}/actions/runs/147/attempts/2/jobs`));
});

test("downloads only failed jobs from the exact attempt and strips sensitive log values", async () => {
  const { client, requests } = setup();
  await assert.rejects(
    client.getFailedJobLog({ ...target, jobId: 123 }),
    /did not list that job/,
  );
  assert.ok(!requests.includes(`${prefix}/actions/jobs/123/logs`));
  const { log } = await client.getFailedJobLog({ ...target, jobId: 999 });
  assert.equal(log.scope, "job");
  assert.equal(log.stepNumber, null);
  assert.deepEqual(log.lines, [
    {
      number: 1,
      text: "2026-12-01T00:00:00Z ##[error]An expected test failed",
    },
    { number: 2, text: "MY_SECRET=[REDACTED]" },
    { number: 3, text: "Authorization: Bearer [REDACTED]" },
  ]);
});

test("can request only one verified step", async () => {
  const { client, requests } = setup();
  await assert.rejects(
    client.getFailedJobLog({ ...target, jobId: 999, stepNumber: 5 }),
    /did not list that step/,
  );
  assert.ok(!requests.some((path) => path.includes("/logs")));
  const { log } = await client.getFailedJobLog({
    ...target,
    jobId: 999,
    stepNumber: 2,
  });
  assert.equal(log.scope, "step");
  assert.equal(log.stepNumber, 2);
  assert.ok(requests.includes(`${prefix}/actions/jobs/999/steps/2/logs`));
});

test("rejects redirect locations outside supported GitHub log storage", async () => {
  const { client, requests } = setup((url) =>
    url.pathname.endsWith("/logs")
      ? new Response(null, {
          status: 302,
          headers: { location: "https://example.test/untrusted" },
        })
      : undefined,
  );
  await assert.rejects(
    client.getFailedJobLog({ ...target, jobId: 999 }),
    /supported log download/,
  );
  assert.ok(!requests.includes("/untrusted"));
  assert.equal(
    checkedLogUrl("https://admin:pw@logs.blob.core.windows.net/workflow"),
    undefined,
  );
  assert.equal(
    checkedLogUrl("https://github.com@localhost/workflow"),
    undefined,
  );
});

test("loads the workflow YAML at the run’s exact commit", async () => {
  const { client } = setup();
  const workflow = await client.getWorkflowSource(target);
  assert.equal(workflow.path, ".github/workflows/ci.yml");
  assert.equal(workflow.source, "name: CI\n");
  assert.equal(workflow.run.headSha, sha);
});

test("opens a workflow with no runs by workflow ID and resolved ref", async () => {
  const path = ".github/workflows/nightly.yml";
  const branch = "refs/heads/feature/checks";
  let returnedPath = path;
  const { client, requests } = setup((url) => {
    if (url.pathname === prefix + "/actions/workflows/45")
      return Response.json({ id: 45, path, state: "disabled_manually" });
    if (url.pathname.startsWith(prefix + "/commits/")) {
      assert.equal(
        decodeURIComponent(url.pathname.split("/commits/")[1]),
        branch,
      );
      return Response.json({ sha });
    }
    if (
      url.pathname ===
      prefix + "/contents/.github%2Fworkflows%2Fnightly.yml"
    ) {
      assert.equal(url.searchParams.get("ref"), sha);
      return Response.json({
        type: "file",
        path: returnedPath,
        encoding: "base64",
        content: "bmFtZTogQ0kK",
        size: 9,
      });
    }
  });
  const input = {
    owner: "Acme",
    repo: "pipeline",
    workflowId: 45,
    expectedRepositoryId: 77,
    ref: branch,
  };
  await assert.rejects(
    client.getRepositoryWorkflowSource({ ...input, expectedRepositoryId: 98 }),
    /repository changed/,
  );
  assert.equal(requests.filter((url) => url.startsWith(prefix)).length, 0);
  const file = await client.getRepositoryWorkflowSource(input);
  assert.deepEqual(file, {
    source: "name: CI\n",
    fileOrigin: { ...input, path, headSha: sha },
  });
  assert.equal(
    requests.some((url) => url.includes("/actions/runs")),
    false,
  );
  returnedPath = ".github/workflows/different.yml";
  await assert.rejects(
    client.getRepositoryWorkflowSource(input),
    /requested workflow YAML/,
  );
});

test("bounds both the downloaded body and returned excerpt", async () => {
  let cancelled = false;
  const oversized = new Uint8Array(MAX_LOG_BYTES + 10_000).fill(0x61);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("first line\n"));
      controller.enqueue(oversized);
    },
    cancel() {
      cancelled = true;
    },
  });
  const result = await readLog(new Response(body));
  assert.ok(cancelled);
  assert.deepEqual(result, { text: "first line", sourceTruncated: true });

  const text = [
    ...Array.from({ length: 50 }, (_, i) => `log line ${i}`),
    "##[error]Failed",
    "-----BEGIN PRIVATE KEY-----",
    "private material",
    "-----END PRIVATE KEY-----",
    "a".repeat(400),
  ].join("\n");
  const excerpt = logExcerpt(text, false);
  assert.equal(excerpt.lines.length, 32);
  assert.equal(excerpt.lines[0]?.number, 24);
  assert.equal(excerpt.lines[28]?.text, "[REDACTED]");
  assert.equal(excerpt.lines.at(-1)?.text.length, 320);
  assert.ok(excerpt.truncated);
});

test("keeps a detailed error in the bounded excerpt when a generic exit footer follows", () => {
  const detail = "##[error]Expected the fixture status to be ready";
  const footer = "##[error]Process completed with exit code 1.";
  const output = [
    "Running fixture assertions",
    detail,
    ...Array.from({ length: 70 }, () => "Additional output"),
    footer,
  ].join("\n");
  const excerpt = logExcerpt(output, false);
  assert.ok(excerpt.truncated);
  assert.equal(excerpt.lines.find(({ text }) => text === detail)?.number, 2);
  assert.equal(
    excerpt.lines.some(({ text }) => text === footer),
    false,
  );
  assert.equal(logExcerpt(footer, false).lines[0]?.text, footer);
});

test("MCP tool guards provider calls and keeps workflow source out of model content", async () => {
  const scopedQueries: string[] = [];
  const { requests, fetch } = setup((url) => {
    if (url.pathname === prefix + "/actions/workflows")
      return Response.json({ total_count: 0, workflows: [] });
    if (url.pathname === `${prefix}/actions/runs`) {
      scopedQueries.push(url.searchParams.get("branch") ?? "");
      scopedQueries.push(url.searchParams.get("status") ?? "");
      scopedQueries.push(url.searchParams.get("page") ?? "");
      return Response.json(
        { total_count: 60, workflow_runs: [run] },
        {
          headers: {
            link: '<https://api.github.com/example?page=3>; rel="next"',
          },
        },
      );
    }
  });
  const mcp = new McpServer({ name: "daggler-test", version: "1.0.0" });
  const resourceMetadataUrl =
    "https://daggler.example.test/.well-known/oauth-protected-resource/mcp";
  const mcpToken = "test-valid-mcp-token";
  registerGitHubTools(mcp, {
    authorize: async (authInfo) =>
      authInfo?.token === mcpToken ? githubToken : undefined,
    workflowResourceUri: "ui://daggler/workflow.html",
    resourceMetadataUrl,
    fetch,
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const send = clientTransport.send.bind(clientTransport);
  let authInfo: AuthInfo | undefined;
  clientTransport.send = (message, options) =>
    send(message, { ...options, authInfo });
  const client = new Client({ name: "daggler-test-client", version: "1.0.0" });
  await mcp.connect(serverTransport);
  try {
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    const profile = tools.find(({ name }) => name === "get_github_profile");
    assert.equal(profile?._meta?.["openai/profile"], true);
    assert.deepEqual(profile?._meta?.securitySchemes, [
      { type: "oauth2", scopes: ["ci:read"] },
    ]);

    const open = { name: "open_run_workflow", arguments: target };
    const discover = {
      name: "list_repository_workflows",
      arguments: {
        owner: target.owner,
        repo: target.repo,
        filters: { pullRequestNumber: 7 },
      },
    };
    assert.equal((await client.callTool(discover)).isError, true);
    const unauthorized = await client.callTool(open);
    assert.equal(unauthorized.isError, true);
    assert.deepEqual(requests, []);
    assert.match(
      JSON.stringify(unauthorized._meta),
      /oauth-protected-resource\/mcp/,
    );

    authInfo = {
      token: mcpToken,
      clientId: "daggler-tests",
      scopes: ["other:read"],
    };
    assert.equal((await client.callTool(open)).isError, true);
    assert.deepEqual(requests, []);

    authInfo = { ...authInfo, scopes: ["ci:read"] };
    const catalog = await client.callTool(discover);
    assert.equal(catalog.isError, undefined);
    assert.equal(catalog.structuredContent?.kind, "github-workflows");
    assert.deepEqual(catalog.structuredContent?.filters, {
      pullRequestNumber: 7,
    });
    const filtered = await client.callTool({
      name: "list_workflow_runs",
      arguments: {
        owner: target.owner,
        repo: target.repo,
        branch: "main",
        status: "failure",
        page: 2,
      },
    });
    assert.equal(filtered.isError, undefined);
    assert.deepEqual(scopedQueries, ["main", "failure", "2"]);
    assert.equal(filtered.structuredContent?.hasNextPage, true);
    assert.deepEqual(filtered.structuredContent?.filters, {
      branch: "main",
      status: "failure",
    });

    const result = await client.callTool(open);
    assert.equal(result.isError, undefined);
    assert.ok(requests.includes(`${prefix}/actions/runs/147/attempts/2`));
    assert.match(JSON.stringify(result._meta), /name: CI/);
    assert.doesNotMatch(JSON.stringify(result.structuredContent), /name: CI/);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(githubToken));
  } finally {
    await client.close();
    await mcp.close();
  }
});

test("checks use the commit of the requested attempt, including external providers", async () => {
  const checkPage = "https://github.com/Acme/pipeline/runs/51";
  const urls = [
    checkPage,
    undefined,
    "https://github.com/Acme/other/runs/51",
    "https://example.com/Acme/pipeline/runs/51",
    "https://github.com/Acme/pipeline/issues/12",
  ];
  const { client } = setup((url) =>
    url.pathname === prefix + "/commits/" + sha + "/check-runs"
      ? Response.json({
          total_count: urls.length,
          check_runs: urls.map((html_url, i) => ({
            id: 51 + i,
            name: "Preview",
            app: { name: "Preview CI" },
            status: "completed",
            conclusion: "success",
            html_url,
          })),
        })
      : undefined,
  );
  const result = await client.getCommitChecks(target);
  assert.equal(result.headSha, sha);
  assert.equal(result.checks[0]?.app, "Preview CI");
  assert.deepEqual(
    result.checks.map((check) => check.url),
    [checkPage, null, null, null, null],
  );
});

test("completed successful jobs get bounded logs while the failure-only tool keeps its contract", async () => {
  const { client } = setup((url) =>
    url.pathname.endsWith("/attempts/2/jobs")
      ? Response.json({
          total_count: 1,
          jobs: [{ ...job, conclusion: "success" }],
        })
      : undefined,
  );
  assert.equal(
    (await client.getJobLog({ ...target, jobId: 999 })).job.conclusion,
    "success",
  );
  await assert.rejects(
    client.getFailedJobLog({ ...target, jobId: 999 }),
    /no completed failure/,
  );
});
