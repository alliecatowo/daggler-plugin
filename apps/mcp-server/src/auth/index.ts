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
import express from "express";
import {
  parseSandboxRunAllowlist,
  type SandboxRunPolicy,
} from "../run-actions/policy.ts";
import { parseSandboxPublishPolicy } from "../publish/policy.ts";
import { createGitHubOAuth } from "./github-oauth.ts";
import { DagglerOAuthProvider } from "./provider.ts";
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
  return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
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
  return value;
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
  const provider = new DagglerOAuthProvider(
    store,
    github,
    issuer,
    resource,
    new Set([defaultRedirect, ...redirectUris.map(validateRedirect)]),
    sandboxRunAllowlist,
    publishPolicy,
    reviewerPasswordHash,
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
  app.post(
    "/oauth/consent",
    express.urlencoded({ extended: false, limit: "4kb" }),
    (req, res) => {
      provider.consent(req, res);
    },
  );
  app.get(githubCallback, async (req, res) => {
    await provider.callback(req, res);
  });
  // The SDK sends authorization errors to the registered client. Include RFC 9207
  // issuer identification in those responses as well as our success redirects.
  app.use("/authorize", (_req, res, next) => {
    const location = res.location.bind(res);
    res.location = (target) => {
      const destination = new URL(target);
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
      const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? "")?.[1];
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
    proxyHops: Number(env.DAGGLER_TRUST_PROXY_HOPS ?? "0"),
    sandboxRunAllowlist: parseSandboxRunAllowlist(
      env.DAGGLER_SANDBOX_RUN_ACTIONS,
    ),
    publishPolicy: parseSandboxPublishPolicy(env.DAGGLER_SANDBOX_PUBLISH),
  });
}
