import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [endpoint, repository, run] = process.argv.slice(2);
const [owner, repo] = repository?.split("/") ?? [];
const runId = Number(run);
if (!endpoint || !owner || !repo || !Number.isSafeInteger(runId) || runId < 1) {
  console.error(
    "Usage: node scripts/verify-github-account.mjs <mcp-url> <owner/repo> <failed-run-id>",
  );
  process.exit(2);
}

const serverUrl = new URL(endpoint);
assert.equal(serverUrl.protocol, "https:");
const local = "http://127.0.0.1:8789";
const redirectUrl = `${local}/callback`;
const state = crypto.randomUUID();
let clientInformation;
let tokens;
let verifier;
let authorization;

const provider = {
  redirectUrl,
  clientMetadata: {
    redirect_uris: [redirectUrl],
    token_endpoint_auth_method: "none",
  },
  state: () => state,
  clientInformation: () => clientInformation,
  saveClientInformation(info) {
    clientInformation = info;
  },
  tokens: () => tokens,
  saveTokens(value) {
    tokens = value;
  },
  codeVerifier: () => verifier,
  saveCodeVerifier(value) {
    verifier = value;
  },
  redirectToAuthorization(url) {
    authorization = url;
  },
};
const discovery = {
  serverUrl,
  resourceMetadataUrl: new URL(
    "/.well-known/oauth-protected-resource/mcp",
    serverUrl,
  ),
  scope: "ci:read",
};

const server = createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  if (request.headers.host !== "127.0.0.1:8789" || request.method !== "GET") {
    response.writeHead(403).end();
    return;
  }
  const url = new URL(request.url, local);
  if (url.pathname === "/" && authorization) {
    response.writeHead(303, { location: authorization.href }).end();
    return;
  }
  const code = url.searchParams.get("code");
  if (
    url.pathname !== "/callback" ||
    url.searchParams.get("state") !== state ||
    url.searchParams.get("iss") !== `${serverUrl.origin}/` ||
    !code
  ) {
    response.writeHead(400).end("OAuth callback could not be verified.");
    return;
  }
  authorization = undefined;
  try {
    assert.equal(
      await auth(provider, { ...discovery, authorizationCode: code }),
      "AUTHORIZED",
    );
    const evidence = await verify();
    response
      .writeHead(200, { "content-type": "text/plain; charset=utf-8" })
      .end(
        "Passed: linked GitHub account, exact run, failed job log, workflow source, and private draft.",
      );
    console.log(JSON.stringify(evidence, null, 2));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("Verification step:")
    ) {
      console.error(error.message);
    } else {
      console.error(
        "OAuth exchange or live verification failed. No tokens were written to disk.",
      );
    }
    response
      .writeHead(502)
      .end(
        "Daggler could not complete the verification. See the terminal for the failing step.",
      );
    process.exitCode = 1;
  } finally {
    tokens = undefined;
    clearTimeout(timeout);
    server.close();
  }
});

async function verify() {
  const client = new Client({
    name: "daggler-github-verification",
    version: "0.1.0",
  });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(serverUrl, { authProvider: provider }),
    );
    async function call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError || !result.structuredContent)
        throw new Error(`Verification step: ${name} failed`);
      return result;
    }

    const profile = (await call("get_github_profile")).structuredContent;
    const access = { owner, repo, runId };
    const { run: details, jobs } = (await call("get_workflow_run", access))
      .structuredContent;
    const job = jobs.find((candidate) => candidate.conclusion === "failure");
    if (!job || details.id !== runId || details.conclusion !== "failure") {
      throw new Error(
        "Verification step: expected the exact failed sandbox run",
      );
    }
    const log = (
      await call("get_failed_job_log", {
        ...access,
        attempt: details.attempt,
        jobId: job.id,
      })
    ).structuredContent;
    if (
      !log.log.lines.some(({ text }) =>
        text.includes("Daggler sandbox intentionally failed"),
      )
    ) {
      throw new Error(
        "Verification step: expected sandbox failure evidence in the redacted log",
      );
    }
    const workflow = await call("open_run_workflow", {
      ...access,
      attempt: details.attempt,
    });
    if (
      workflow.structuredContent.run.headSha !== details.headSha ||
      !workflow._meta?.workflowDocument?.source
    ) {
      throw new Error(
        "Verification step: expected workflow YAML at the run commit",
      );
    }

    const draft = await call("create_run_workflow_draft", {
      ...access,
      attempt: details.attempt,
      headSha: details.headSha,
    });
    const { draftId, revision } = draft.structuredContent;
    const edit = await call("apply_workflow_edit", {
      draftId,
      expectedRevision: revision,
      operationId: crypto.randomUUID(),
      commands: [
        {
          type: "job.add",
          jobId: "verify_plugin",
          runsOn: "ubuntu-latest",
          needs: ["verify"],
          steps: [{ type: "run", run: "echo Daggler" }],
        },
      ],
    });
    if (
      edit.structuredContent.revision !== 1 ||
      !edit._meta?.diff?.includes("+  verify_plugin:")
    ) {
      throw new Error(
        "Verification step: expected a source diff from revision one",
      );
    }
    return {
      accountLinked: Boolean(profile.id),
      runId,
      attempt: details.attempt,
      failedJobId: job.id,
      logLineCount: log.log.lines.length,
      sourceSha: details.headSha,
      draftRevision: edit.structuredContent.revision,
    };
  } finally {
    await client.close();
  }
}

assert.equal(await auth(provider, discovery), "REDIRECT");
server.listen(8789, "127.0.0.1", () =>
  console.log(`Open ${local} to link GitHub and verify the hosted plugin.`),
);
const timeout = setTimeout(() => server.close(), 10 * 60_000);
