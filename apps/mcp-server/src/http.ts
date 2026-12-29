import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { fileURLToPath } from "node:url";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { extractBearerToken } from "./auth/challenges.ts";
import { createDagglerAuthFromEnv, type DagglerAuth } from "./auth/index.ts";
import { isLoopbackHostname } from "./crypto.ts";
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
const builtClaudeUi = new URL(
  "../../claude-ui/dist/index.html",
  import.meta.url,
);

interface HttpOptions {
  allowedHosts?: readonly string[];
  allowedOrigins?: readonly string[];
  uiFile?: URL;
  claudeUiFile?: URL;
  devPreviewPort?: number;
  buildRevision?: string;
  appsChallenge?: string;
  auth?: DagglerAuth;
  drafts?: WorkflowDraftStore;
  events?: ReturnType<typeof createCiEvents>;
  runActions?: ReturnType<typeof createSandboxRunActions>;
  publisher?: SandboxPublisher;
}

const uiCache = new Map<string, { mtimeMs: number; html: string }>();

async function readCachedUi(file: URL): Promise<string> {
  const path = fileURLToPath(file);
  const info = await stat(path);
  const cached = uiCache.get(path);
  if (cached && cached.mtimeMs === info.mtimeMs) return cached.html;
  const html = await readFile(path, "utf8");
  if (uiCache.size > 8) uiCache.clear();
  uiCache.set(path, { mtimeMs: info.mtimeMs, html });
  return html;
}

function createIpLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (ip: string): number | undefined => {
    const ts = Date.now();
    let bucket = buckets.get(ip);
    if (!bucket || bucket.resetAt <= ts) {
      if (buckets.size > 4096) {
        for (const [key, entry] of buckets) {
          if (entry.resetAt <= ts) buckets.delete(key);
        }
      }
      bucket = { count: 0, resetAt: ts + windowMs };
      buckets.set(ip, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      return Math.max(1, Math.ceil((bucket.resetAt - ts) / 1000));
    }
    return undefined;
  };
}

export function createHttpServer({
  allowedHosts = [],
  allowedOrigins = [],
  uiFile,
  claudeUiFile,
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
  const isProd = Boolean(
    auth &&
    auth.host &&
    !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(auth.host),
  );
  const allowedLocalOrigins = new Set([
    ...(!isProd
      ? [`http://localhost:${inspectPort}`, `http://127.0.0.1:${inspectPort}`]
      : []),
    ...allowedOrigins,
  ]);
  const acceptedHosts = new Set(
    [...(auth ? [...allowedHosts, auth.host] : allowedHosts)].map((item) =>
      item.toLowerCase(),
    ),
  );
  const reviewerSessions = new ReviewerSessions();
  const detachRevoke = auth?.onRevoke((event) => {
    if (event.kind === "connection") {
      events?.deleteSubscriptionsForGrant(event.id);
      reviewerSessions.delete(event.id);
    } else {
      events?.deleteSubscriptionsForUser(event.userId);
    }
  });
  const checkMcpLimit = createIpLimiter(300, 60_000);
  const checkWebhookLimit = createIpLimiter(600, 60_000);

  const server = createServer(async (request, response) => {
    const host = request.headers.host?.toLowerCase();
    const origin = request.headers.origin;
    const address = server.address();
    const port = typeof address === "object" ? address?.port : undefined;
    const localHost =
      host === `localhost:${port}` ||
      host === `127.0.0.1:${port}` ||
      host === `[::1]:${port}`;
    const pathname = request.url?.split("?", 1)[0] ?? "/";
    const remoteIp = request.socket.remoteAddress ?? "unknown";

    if (!host || (!localHost && !acceptedHosts.has(host))) {
      response.writeHead(403).end("Forbidden");
      return;
    }

    if (isProd) {
      response.setHeader(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains",
      );
    }
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader("Referrer-Policy", "no-referrer");

    if (auth?.handle(request, response)) return;

    if (events && pathname === GITHUB_WEBHOOK_PATH) {
      const retryAfter = checkWebhookLimit(remoteIp);
      if (retryAfter !== undefined) {
        response
          .writeHead(429, { "Retry-After": String(retryAfter) })
          .end("Too Many Requests");
        return;
      }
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
      request.method === "OPTIONS" &&
      origin !== undefined &&
      (pathname === "/mcp" || pathname === "/claude/mcp")
    ) {
      response
        .writeHead(204, {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers":
            "Content-Type, Authorization, Accept, MCP-Protocol-Version",
          "Access-Control-Max-Age": "600",
          Vary: "Origin",
        })
        .end();
      return;
    }

    if (
      pathname === appsChallengePath &&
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

    if (pathname === "/healthz" && request.method === "GET") {
      response
        .writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        })
        .end(JSON.stringify({ status: "ok", ...(commit && { commit }) }));
      return;
    }

    if (
      (pathname === "/" || pathname === "/claude") &&
      request.method === "GET"
    ) {
      const isClaudePage = pathname === "/claude";
      if (!isClaudePage && localHost && devPreviewPort !== undefined) {
        response
          .writeHead(307, {
            Location: `http://127.0.0.1:${devPreviewPort}/`,
            "Cache-Control": "no-store",
          })
          .end();
        return;
      }
      try {
        const html = await readCachedUi(
          isClaudePage ? (claudeUiFile ?? builtClaudeUi) : (uiFile ?? builtUi),
        );
        response
          .writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          })
          .end(html);
      } catch {
        response.writeHead(503).end("The workflow viewer is unavailable.");
      }
      return;
    }

    if (pathname !== "/mcp" && pathname !== "/claude/mcp") {
      response.writeHead(404).end("Not Found");
      return;
    }

    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end("Method Not Allowed");
      return;
    }

    const retryAfter = checkMcpLimit(remoteIp);
    if (retryAfter !== undefined) {
      response
        .writeHead(429, { "Retry-After": String(retryAfter) })
        .end("Too Many Requests");
      return;
    }

    const isClaudeEndpoint = pathname === "/claude/mcp";
    if (origin !== undefined) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Vary", "Origin");
    }
    response.setHeader("Cache-Control", "no-store");

    try {
      const authenticatedRequest: IncomingMessage & { auth?: AuthInfo } =
        request;
      const token = extractBearerToken(request.headers.authorization);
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
      const eventRequest =
        !isClaudeEndpoint && !reviewer && events && auth
          ? await authenticateEventRequest(
              authenticatedRequest,
              response,
              auth.resourceMetadataUrl,
            )
          : undefined;
      if (eventRequest?.handled) return;

      const mcp = createMcpServer({
        platform: isClaudeEndpoint ? "claude" : "openai",
        uiFile: isClaudeEndpoint ? claudeUiFile : uiFile,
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
      if (!isClaudeEndpoint && !reviewer) events?.register(mcp);
      await mcp.connect(transport);
      await transport.handleRequest(
        authenticatedRequest,
        response,
        eventRequest?.body,
      );
    } catch (error) {
      console.error(
        "MCP request failed",
        error instanceof Error ? error.name : "Error",
      );
      if (!response.headersSent) {
        response.writeHead(500).end("Internal Server Error");
      } else {
        response.end();
      }
    }
  });

  server.once("close", () => {
    detachRevoke?.();
    reviewerSessions.close();
  });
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
          endpoint.protocol === "http:" && isLoopbackHostname(endpoint.hostname)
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
  if (githubSecret && !auth) {
    console.warn(
      "DAGGLER_GITHUB_WEBHOOK_SECRET is set without OAuth configuration; GitHub events are disabled.",
    );
  }
  if (publishPolicy && !auth) {
    console.warn(
      "DAGGLER_SANDBOX_PUBLISH is set without OAuth configuration; sandbox publishing is disabled.",
    );
  }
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
  let closing = false;
  server.once("close", () => {
    void Promise.allSettled([
      events?.close(),
      Promise.resolve(runActions?.close()),
      Promise.resolve(publisher?.close()),
      Promise.resolve(drafts?.close()),
      Promise.resolve(auth?.close()),
    ]);
  });
  const gracefulShutdown = (immediate: boolean) => {
    if (closing) return;
    closing = true;
    const timer = setTimeout(() => {
      server.closeAllConnections();
      process.exit(0);
    }, 5_000).unref();
    server.close(() => {
      clearTimeout(timer);
      process.exit(0);
    });
    if (immediate) server.closeAllConnections();
  };
  process.once("SIGTERM", () => gracefulShutdown(false));
  process.once("SIGINT", () => gracefulShutdown(true));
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
