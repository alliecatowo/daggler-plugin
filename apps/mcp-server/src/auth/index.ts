import type { IncomingMessage, ServerResponse } from "node:http";
import type { SandboxPublishPolicy } from "@daggler/ci-contracts";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import {
  createOAuthMetadata,
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthMetadataRouter,
  mcpAuthRouter,
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { isLoopbackHostname } from "../crypto.ts";
import {
  parseSandboxRunAllowlist,
  type SandboxRunPolicy,
} from "../run-actions/policy.ts";
import { parseSandboxPublishPolicy } from "../publish/policy.ts";
import { extractBearerToken } from "./challenges.ts";
import { createGitHubOAuth } from "./github-oauth.ts";
import { DagglerOAuthProvider, type RevocationEvent } from "./provider.ts";
import { AuthStore, type RepositoryPreference } from "./storage.ts";

export {
  DAGGLER_CI_READ_SCOPE,
  DAGGLER_CI_RUN_SCOPE,
  type GitHubIdentity,
} from "./provider.ts";

const githubCallback = "/oauth/github/callback";
const defaultRedirect = "https://chatgpt.com/connector_platform_oauth_redirect";

function publicOrigin(origin: string) {
  const url = new URL(origin);
  if (
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && isLoopback(url)))
  ) {
    throw new Error(
      "DAGGLER_PUBLIC_URL must be an HTTPS origin (or HTTP loopback for development).",
    );
  }
  return url;
}

function isLoopback(url: URL) {
  return isLoopbackHostname(url.hostname);
}

function validateRedirect(value: string) {
  const url = new URL(value);
  if (
    url.hash ||
    url.username ||
    url.password ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && isLoopback(url)))
  )
    throw new Error(
      "OAuth redirect allowlist entries must use HTTPS or HTTP loopback.",
    );
  return url.href;
}

function createRateLimiter(maxRequests: number, windowMs: number) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const ts = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= ts) {
      if (buckets.size > 2048) {
        for (const [k, v] of buckets) {
          if (v.resetAt <= ts) buckets.delete(k);
        }
      }
      bucket = { count: 0, resetAt: ts + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      res.set("Retry-After", String(Math.ceil((bucket.resetAt - ts) / 1000)));
      res.status(429).send("Too many requests. Retry shortly.");
      return;
    }
    next();
  };
}

export function createDagglerAuth({
  origin,
  clientId,
  clientSecret,
  databasePath,
  encryptionKey,
  redirectUris = [],
  sandboxRunAllowlist = [],
  publishPolicy,
  reviewerPasswordHash,
  proxyHops = 0,
  onRevoke,
  request,
}: {
  origin: string;
  clientId: string;
  clientSecret: string;
  databasePath: string;
  encryptionKey: Buffer;
  redirectUris?: readonly string[];
  sandboxRunAllowlist?: readonly SandboxRunPolicy[];
  publishPolicy?: SandboxPublishPolicy;
  reviewerPasswordHash?: string;
  proxyHops?: number;
  onRevoke?: (event: RevocationEvent) => void;
  request?: typeof fetch;
}) {
  const issuer = publicOrigin(origin);
  const resource = new URL("/mcp", issuer);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resource);
  const callbackUrl = new URL(githubCallback, issuer);
  if (encryptionKey.length !== 32)
    throw new Error("OAuth storage requires a 32-byte key.");
  if (!clientId || !clientSecret)
    throw new Error("GitHub App OAuth credentials are required.");
  if (!Number.isInteger(proxyHops) || proxyHops < 0)
    throw new Error("OAuth proxy hops must be a nonnegative integer.");

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", proxyHops);
  const store = new AuthStore(databasePath, encryptionKey);
  const github = createGitHubOAuth({
    clientId,
    clientSecret,
    redirectUri: callbackUrl.href,
    request,
  });
  const revocationListeners = new Set<(event: RevocationEvent) => void>();
  if (onRevoke) revocationListeners.add(onRevoke);
  const provider = new DagglerOAuthProvider(
    store,
    github,
    issuer,
    resource,
    new Set([defaultRedirect, ...redirectUris.map(validateRedirect)]),
    sandboxRunAllowlist,
    publishPolicy,
    reviewerPasswordHash,
    (event) => {
      for (const listener of revocationListeners) {
        try {
          listener(event);
        } catch (error) {
          console.error(
            "Daggler revocation listener failed",
            error instanceof Error ? error.name : "Error",
          );
        }
      }
    },
  );
  const options = {
    provider,
    issuerUrl: issuer,
    resourceServerUrl: resource,
    resourceName: "Daggler",
    scopesSupported: [...provider.scopesSupported],
  };
  const metadata = {
    ...createOAuthMetadata(options),
    authorization_response_iss_parameter_supported: true,
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
  };

  app.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("X-Frame-Options", "DENY");
    next();
  });
  const oauthLimit = createRateLimiter(60, 60_000);
  app.post(
    "/oauth/consent",
    oauthLimit,
    express.urlencoded({ extended: false, limit: "4kb" }),
    (req, res) => {
      provider.consent(req, res);
    },
  );
  app.all("/oauth/consent", (_req, res) => {
    res.set("Allow", "POST").status(405).send("Method Not Allowed");
  });
  app.get(githubCallback, oauthLimit, async (req, res) => {
    await provider.callback(req, res);
  });
  app.all(githubCallback, (_req, res) => {
    res.set("Allow", "GET").status(405).send("Method Not Allowed");
  });
  // The SDK sends authorization errors to the registered client. Include RFC 9207
  // issuer identification in those responses as well as our success redirects.
  app.use("/authorize", (_req, res, next) => {
    const location = res.location.bind(res);
    res.location = (target) => {
      const destination = new URL(target, issuer);
      destination.searchParams.set("iss", issuer.href);
      return location(destination.href);
    };
    next();
  });
  app.use(mcpAuthMetadataRouter({ ...options, oauthMetadata: metadata }));
  // The SDK can reject metadata before invoking clientsStore. Keep diagnostics to
  // fixed categories; SDK validation messages may contain caller-supplied text.
  app.post("/register", (_req, res, next) => {
    const sendJson = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode === 400) {
        const detail: unknown = body?.error_description;
        const known = [
          "DCR_METHOD_MISSING",
          "DCR_METHOD_UNSUPPORTED",
          "DCR_REDIRECT_NOT_ALLOWED",
          "DCR_SCOPE_UNSUPPORTED",
        ];
        const reason =
          typeof detail === "string" && known.includes(detail)
            ? detail
            : "DCR_INVALID_METADATA";
        console.warn("Daggler OAuth registration rejected", reason);
      }
      return sendJson(body);
    };
    next();
  });
  app.use(mcpAuthRouter(options));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    const status =
      typeof (err as { status?: unknown })?.status === "number"
        ? (err as { status: number }).status
        : 500;
    res.set(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    res
      .status(status >= 400 && status < 600 ? status : 500)
      .send(
        status === 400 || status === 413
          ? "Invalid OAuth request."
          : "OAuth request failed.",
      );
  });

  const routes = new Set([
    "/authorize",
    "/token",
    "/register",
    "/revoke",
    "/oauth/consent",
    githubCallback,
    "/.well-known/oauth-authorization-server",
    new URL(resourceMetadataUrl).pathname,
  ]);
  return {
    resourceMetadataUrl,
    host: issuer.host,
    githubCallbackUrl: callbackUrl.href,
    handle(req: IncomingMessage, res: ServerResponse) {
      if (!routes.has(req.url?.split("?", 1)[0] ?? "")) return false;
      app(req, res);
      return true;
    },
    verifyAccessToken(token: string) {
      return provider.verifyAccessToken(token);
    },
    githubIdentity(auth: AuthInfo | undefined) {
      return provider.githubIdentity(auth);
    },
    githubRunIdentity(auth: AuthInfo | undefined) {
      return provider.githubRunIdentity(auth);
    },
    githubRunGrant(auth: AuthInfo | undefined) {
      return provider.githubRunGrant(auth);
    },
    onRevoke(listener: (event: RevocationEvent) => void) {
      revocationListeners.add(listener);
      return () => {
        revocationListeners.delete(listener);
      };
    },
    githubPublishGrant(auth: AuthInfo | undefined) {
      return provider.githubPublishGrant(auth);
    },
    githubSubscriptionGrant(auth: AuthInfo | undefined) {
      return provider.githubSubscriptionGrant(auth);
    },
    githubIdentityForGrant(grantId: string) {
      return provider.githubIdentityForGrant(grantId);
    },
    getRepositoryPreference(grantId: string) {
      return store.getRepositoryPreference(grantId);
    },
    setRepositoryPreference(
      grantId: string,
      value: RepositoryPreference | null,
    ) {
      return store.setRepositoryPreference(grantId, value);
    },
    async authenticate(header: string | undefined) {
      const token = extractBearerToken(header);
      if (!token) return undefined;
      try {
        return await provider.githubIdentity(
          await provider.verifyAccessToken(token),
        );
      } catch (error) {
        if (error instanceof InvalidTokenError) return undefined;
        throw error;
      }
    },
    revokeGitHubUser(userId: number) {
      provider.revokeGitHubUser(userId);
    },
    close() {
      store.close();
    },
  };
}

export type DagglerAuth = ReturnType<typeof createDagglerAuth>;

export function createDagglerAuthFromEnv(
  env = process.env,
): DagglerAuth | undefined {
  const clientId = env.DAGGLER_GITHUB_CLIENT_ID;
  const clientSecret = env.DAGGLER_GITHUB_CLIENT_SECRET;
  const databasePath = env.DAGGLER_AUTH_DB;
  const key = env.DAGGLER_AUTH_KEY;
  const origin = env.DAGGLER_PUBLIC_URL;
  const enabled = [clientId, clientSecret, databasePath, key].some(Boolean);
  if (!enabled) return undefined;
  if (!clientId || !clientSecret || !databasePath || !key || !origin) {
    throw new Error(
      "Configure DAGGLER_PUBLIC_URL, DAGGLER_GITHUB_CLIENT_ID, DAGGLER_GITHUB_CLIENT_SECRET, DAGGLER_AUTH_DB, and DAGGLER_AUTH_KEY together.",
    );
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) {
    throw new Error(
      "DAGGLER_AUTH_KEY must be 32 random bytes encoded as base64url.",
    );
  }
  const rawProxyHops = env.DAGGLER_TRUST_PROXY_HOPS ?? "0";
  if (!/^(?:0|[1-9]\d*)$/.test(rawProxyHops)) {
    throw new Error(
      "DAGGLER_TRUST_PROXY_HOPS must be a nonnegative base-10 integer.",
    );
  }
  return createDagglerAuth({
    origin,
    clientId,
    clientSecret,
    databasePath,
    encryptionKey: Buffer.from(key, "base64url"),
    redirectUris: [
      ...(env.DAGGLER_OAUTH_REDIRECT_URIS?.split(",") ?? []),
      env.DAGGLER_MARKETPLACE_REDIRECT_URI ?? "",
    ]
      .map((redirect) => redirect.trim())
      .filter(Boolean),
    reviewerPasswordHash: env.DAGGLER_REVIEWER_PASSWORD_SHA256,
    proxyHops: Number.parseInt(rawProxyHops, 10),
    sandboxRunAllowlist: parseSandboxRunAllowlist(
      env.DAGGLER_SANDBOX_RUN_ACTIONS,
    ),
    publishPolicy: parseSandboxPublishPolicy(env.DAGGLER_SANDBOX_PUBLISH),
  });
}
