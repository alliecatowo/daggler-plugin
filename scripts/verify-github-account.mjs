import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [endpoint, repository, run] = process.argv.slice(2);
const repoParts = repository?.split("/") ?? [];
const [owner, repo] = repoParts;
const segmentPattern = /^[A-Za-z0-9._-]+$/;
const validSegment = (value) =>
  Boolean(value) &&
  value !== "." &&
  value !== ".." &&
  segmentPattern.test(value);
const runId = Number(run);
let serverUrl;
try {
  serverUrl = endpoint ? new URL(endpoint) : undefined;
} catch {
  serverUrl = undefined;
}
if (
  !serverUrl ||
  serverUrl.protocol !== "https:" ||
  repoParts.length !== 2 ||
  !validSegment(owner) ||
  !validSegment(repo) ||
  !Number.isSafeInteger(runId) ||
  runId < 1
) {
  console.error(
    "Usage: node scripts/verify-github-account.mjs <https-mcp-url> <owner/repo> <failed-run-id>",
  );
  process.exit(2);
}

const state = crypto.randomUUID();
const stateBytes = Buffer.from(state, "utf8");
const stateMatches = (candidate) => {
  if (typeof candidate !== "string") return false;
  const candidateBytes = Buffer.from(candidate, "utf8");
  return (
    candidateBytes.length === stateBytes.length &&
    timingSafeEqual(candidateBytes, stateBytes)
  );
};
let expectedHost;
let local;
let redirectUrl;
let clientInformation;
let tokens;
let verifier;
let authorization;
let timeout;

const server = createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  if (request.headers.host !== expectedHost || request.method !== "GET") {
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
    !stateMatches(url.searchParams.get("state")) ||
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
    shutdown();
  }
});

const shutdown = (exitCode) => {
  if (exitCode !== undefined && process.exitCode === undefined) {
    process.exitCode = exitCode;
  }
  clearTimeout(timeout);
  process.removeListener("SIGINT", onSignal);
  process.removeListener("SIGTERM", onSignal);
  server.closeAllConnections?.();
  server.close();
};
const onSignal = () => {
  tokens = undefined;
  console.error("Verification cancelled before completion.");
  shutdown(1);
};

server.listen(0, "127.0.0.1");
await once(server, "listening");
expectedHost = `127.0.0.1:${server.address().port}`;
local = `http://${expectedHost}`;
redirectUrl = `${local}/callback`;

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

process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);
try {
  assert.equal(await auth(provider, discovery), "REDIRECT");
  console.log(`Open ${local} to link GitHub and verify the hosted plugin.`);
  timeout = setTimeout(() => {
    tokens = undefined;
    console.error("Timed out waiting for the OAuth callback.");
    shutdown(1);
  }, 10 * 60_000);
} catch (error) {
  tokens = undefined;
  shutdown(1);
  throw error;
}
