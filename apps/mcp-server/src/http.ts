import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createDagglerAuthFromEnv, type DagglerAuth } from "./auth/index.ts";
import { WorkflowDraftStore } from "./drafts/index.ts";
import { authenticateEventRequest } from "./events/http-auth.ts";
import { createCiEvents } from "./events/index.ts";
import { GITHUB_WEBHOOK_PATH } from "./github/webhooks.ts";
import { SandboxPublisher } from "./publish/index.ts";
import { parseSandboxPublishPolicy } from "./publish/policy.ts";
import {
  createSandboxRunActions,
  parseSandboxRunAllowlist,
} from "./run-actions/index.ts";
import { ReviewerSessions } from "./reviewer.ts";
import { createMcpServer } from "./server.ts";

const inspectPort = 6274;
const appsChallengePath = "/.well-known/openai-apps-challenge";
const builtUi = new URL("../../chatgpt-ui/dist/index.html", import.meta.url);

interface HttpOptions {
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
  uiFile?: URL;
  devPreviewPort?: number;
  buildRevision?: string;
  appsChallenge?: string;
  auth?: DagglerAuth;
  drafts?: WorkflowDraftStore;
  events?: ReturnType<typeof createCiEvents>;
  runActions?: ReturnType<typeof createSandboxRunActions>;
  publisher?: SandboxPublisher;
}

export function createHttpServer({
  allowedHosts = [],
  allowedOrigins = [],
  uiFile,
  devPreviewPort,
  buildRevision,
  appsChallenge,
  auth,
  drafts,
  events,
  runActions,
  publisher,
}: HttpOptions = {}) {
  if (appsChallenge !== undefined && !/^[ -~]{1,4096}$/.test(appsChallenge))
    throw new Error(
      "DAGGLER_OPENAI_APPS_CHALLENGE must be a single printable line.",
    );
  const commit = buildRevision?.match(/^[a-f0-9]{40}$/)?.[0];
  const allowedLocalOrigins = new Set([
    `http://localhost:${inspectPort}`,
    `http://127.0.0.1:${inspectPort}`,
    ...allowedOrigins,
  ]);
  const acceptedHosts = new Set(
    auth ? [...allowedHosts, auth.host] : allowedHosts,
  );
  const reviewerSessions = new ReviewerSessions();
  const server = createServer(async (request, response) => {
    const host = request.headers.host?.toLowerCase();
    const origin = request.headers.origin;
    const address = server.address();
    const port = typeof address === "object" ? address?.port : undefined;
    const localHost =
      host === `localhost:${port}` || host === `127.0.0.1:${port}`;

    if (!host || (!localHost && !acceptedHosts.has(host))) {
      response.writeHead(403).end("Forbidden");
      return;
    }

    if (auth?.handle(request, response)) return;

    if (events && request.url === GITHUB_WEBHOOK_PATH) {
      try {
        await events.handleGitHubWebhook(request, response);
      } catch {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      }
      return;
    }

    if (origin !== undefined && !allowedLocalOrigins.has(origin)) {
      response.writeHead(403).end("Forbidden");
      return;
    }

    if (
      request.url === appsChallengePath &&
      request.method === "GET" &&
      appsChallenge !== undefined
    ) {
      response
        .writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        })
        .end(appsChallenge);
      return;
    }

    if (request.url === "/healthz" && request.method === "GET") {
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ status: "ok", ...(commit && { commit }) }));
      return;
    }

    if (request.url === "/" && request.method === "GET") {
      if (localHost && devPreviewPort !== undefined) {
        response
          .writeHead(307, {
            Location: `http://127.0.0.1:${devPreviewPort}/`,
            "Cache-Control": "no-store",
          })
          .end();
        return;
      }
      try {
        const html = await readFile(uiFile ?? builtUi, "utf8");
        response
          .writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
          })
          .end(html);
      } catch {
        response.writeHead(503).end("The workflow viewer is unavailable.");
      }
      return;
    }

    if (request.url !== "/mcp") {
      response.writeHead(404).end("Not Found");
      return;
    }

    try {
      const authenticatedRequest: IncomingMessage & { auth?: AuthInfo } =
        request;
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(
        request.headers.authorization ?? "",
      )?.[1];
      if (auth && token) {
        try {
          authenticatedRequest.auth = await auth.verifyAccessToken(token);
        } catch (error) {
          if (!(error instanceof InvalidTokenError)) throw error;
        }
      }
      const session = authenticatedRequest.auth?.extra?.reviewerSession;
      const reviewer =
        typeof session === "string" && auth
          ? { session, resourceMetadataUrl: auth.resourceMetadataUrl }
          : undefined;
      const mcp = createMcpServer({
        uiFile,
        versionHostedWidgets: Boolean(commit),
        ...(reviewer
          ? { reviewer, drafts: reviewerSessions.get(reviewer.session) }
          : { auth, drafts, runActions, publisher }),
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      response.once("close", () => {
        void mcp.close();
      });
      if (!reviewer) events?.register(mcp);
      const eventRequest =
        !reviewer && events && auth
          ? await authenticateEventRequest(
              authenticatedRequest,
              response,
              auth.resourceMetadataUrl,
            )
          : undefined;
      if (eventRequest?.handled) return;
      await mcp.connect(transport);
      await transport.handleRequest(
        authenticatedRequest,
        response,
        eventRequest?.body,
      );
    } catch (error) {
      console.error("MCP request failed", error);
      if (!response.headersSent) {
        response.writeHead(500).end("Internal Server Error");
      } else {
        response.end();
      }
    }
  });

  server.once("close", () => reviewerSessions.close());
  return server;
}

function configList(value: string | undefined) {
  return value
    ?.split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

if (import.meta.main) {
  const publicUrl =
    process.env.DAGGLER_PUBLIC_URL ?? process.env.RENDER_EXTERNAL_URL;
  const endpoint = publicUrl ? new URL(publicUrl) : undefined;
  if (
    endpoint &&
    (endpoint.origin !== endpoint.href.slice(0, -1) ||
      (endpoint.protocol !== "https:" &&
        !(
          endpoint.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(endpoint.hostname)
        )))
  ) {
    throw new Error("DAGGLER_PUBLIC_URL must be an HTTPS origin.");
  }
  const port = Number(
    process.env.PORT ?? process.env.DAGGLER_MCP_PORT ?? "8787",
  );
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("DAGGLER_MCP_PORT must be an integer from 1 to 65535.");
  }
  const devPreviewPort = process.env.DAGGLER_DEV_PREVIEW_PORT
    ? Number(process.env.DAGGLER_DEV_PREVIEW_PORT)
    : undefined;
  if (
    devPreviewPort !== undefined &&
    (!Number.isInteger(devPreviewPort) ||
      devPreviewPort < 1 ||
      devPreviewPort > 65535)
  ) {
    throw new Error(
      "DAGGLER_DEV_PREVIEW_PORT must be an integer from 1 to 65535.",
    );
  }
  const auth = createDagglerAuthFromEnv({
    ...process.env,
    DAGGLER_PUBLIC_URL: endpoint?.origin,
  });
  const drafts =
    auth && process.env.DAGGLER_AUTH_DB
      ? new WorkflowDraftStore(process.env.DAGGLER_AUTH_DB)
      : undefined;
  const key = process.env.DAGGLER_AUTH_KEY;
  const databasePath = process.env.DAGGLER_AUTH_DB;
  const githubSecret = process.env.DAGGLER_GITHUB_WEBHOOK_SECRET;
  const publishPolicy = parseSandboxPublishPolicy(
    process.env.DAGGLER_SANDBOX_PUBLISH,
  );
  const publisher =
    auth && drafts && databasePath && publishPolicy
      ? new SandboxPublisher(databasePath, publishPolicy, drafts)
      : undefined;
  const runActions =
    auth && databasePath
      ? createSandboxRunActions({
          databasePath,
          publicationReceipt: publisher?.publishedReceipt.bind(publisher),
          allowlist: parseSandboxRunAllowlist(
            process.env.DAGGLER_SANDBOX_RUN_ACTIONS,
          ),
        })
      : undefined;
  const events =
    auth && key && databasePath && githubSecret
      ? createCiEvents({
          databasePath,
          encryptionKey: Buffer.from(key, "base64url"),
          githubSecret,
          githubSubscriptionGrant: auth.githubSubscriptionGrant,
          githubIdentityForGrant: auth.githubIdentityForGrant,
          revokeGitHubUser: auth.revokeGitHubUser,
          resourceMetadataUrl: new URL(auth.resourceMetadataUrl),
          callbackHosts: configList(process.env.DAGGLER_EVENT_CALLBACK_HOSTS),
        })
      : undefined;
  const server = createHttpServer({
    devPreviewPort: endpoint ? undefined : devPreviewPort,
    auth,
    drafts,
    events,
    runActions,
    publisher,
    buildRevision: process.env.RENDER_GIT_COMMIT,
    appsChallenge: endpoint
      ? process.env.DAGGLER_OPENAI_APPS_CHALLENGE
      : undefined,
    allowedHosts: [
      ...(endpoint ? [endpoint.host] : []),
      ...(configList(process.env.DAGGLER_MCP_ALLOWED_HOSTS) ?? []).map((host) =>
        host.toLowerCase(),
      ),
    ],
    allowedOrigins: [
      ...(endpoint ? [endpoint.origin] : []),
      ...(configList(process.env.DAGGLER_MCP_ALLOWED_ORIGINS) ?? []),
    ],
  });
  server.once("close", async () => {
    await events?.close();
    runActions?.close();
    publisher?.close();
    drafts?.close();
    auth?.close();
  });
  process.once("SIGTERM", () => server.close());
  process.once("SIGINT", () => {
    // The development watcher must restart even with an open MCP stream.
    server.close();
    server.closeAllConnections();
  });
  server.listen(
    port,
    endpoint?.protocol === "https:" ? "0.0.0.0" : "127.0.0.1",
    () => {
      console.log(
        `Daggler MCP listening at ${endpoint?.origin ?? `http://127.0.0.1:${port}`}/mcp`,
      );
    },
  );
}
