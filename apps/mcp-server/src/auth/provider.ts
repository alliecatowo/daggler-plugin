import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidRequestError,
  InvalidScopeError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Request, Response } from "express";
import { z } from "zod";
import type { SandboxRunPolicy } from "../run-actions/policy.ts";
import type { SandboxPublishPolicy } from "@daggler/ci-contracts";
import type { GitHubOAuth } from "./github-oauth.ts";
import {
  AuthStore,
  digest,
  now,
  opaque,
  type GrantReference,
  type LinkedAccount,
  type ScopedGrant,
} from "./storage.ts";

export const DAGGLER_CI_READ_SCOPE = "ci:read";
export const DAGGLER_CI_RUN_SCOPE = "ci:run";
export const DAGGLER_CI_PUBLISH_SCOPE = "ci:publish";
const accessLifetime = 30 * 60;
const connectionLifetime = 30 * 24 * 60 * 60;
const pendingLifetime = 10 * 60;
const base64url32 = /^[A-Za-z0-9_-]{43}$/;
const formSchema = z.object({
  state: z.string().regex(base64url32),
  action: z.enum(["connect", "cancel", "reviewer"]),
});

export type GitHubIdentity = Pick<
  LinkedAccount,
  "userId" | "login" | "accessToken"
>;

const runConsent = `<section aria-labelledby="run-heading">
  <h2 id="run-heading">GitHub Actions run approvals</h2>
  <p>Allow Daggler to prepare reruns and manual runs in repositories where your
  account and the installed GitHub App have write access. Daggler shows the exact target for
  separate confirmation before sending a run request to GitHub.</p>
</section>`;

const consentPage = (
  state: string,
  scopes: string[],
  reviewer: boolean,
) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect GitHub to Daggler</title>
<style>
:root { color-scheme: light dark; font-family: system-ui, sans-serif }
body { max-width: 28rem; margin: 12vh auto; padding: 1.5rem; line-height: 1.6 }
h1 { font-size: 1.75rem; line-height: 1.2; letter-spacing: -.025em }
button { font: inherit; padding: .55rem 1rem; border: 1px solid; border-radius: 1rem; cursor: pointer }
button + button { margin-left: .5rem }
</style>
<main>
<h1>Connect GitHub to Daggler</h1>
${scopes.includes(DAGGLER_CI_READ_SCOPE) ? "<p>Allow this connection to read workflows, runs, and job logs from repositories you can access through the Daggler GitHub App.</p>" : ""}
${scopes.includes(DAGGLER_CI_RUN_SCOPE) ? runConsent : ""}
${scopes.includes(DAGGLER_CI_PUBLISH_SCOPE) ? "<p>Allow Daggler to publish a separately approved private draft on a new branch in the configured disposable sandbox repository.</p>" : ""}
<form method="post" action="/oauth/consent">
<input name="state" type="hidden" value="${state}">
<button name="action" value="connect" type="submit">Continue to GitHub</button>
<button name="action" value="cancel" type="submit">Cancel</button>
</form>
${
  reviewer
    ? `<form method="post" action="/oauth/consent">
<h2>Reviewer demo</h2><p>Explore synthetic CI data. Private demo drafts expire after one hour.</p>
<input name="state" type="hidden" value="${state}">
<label>Username <input name="username" autocomplete="username" required></label>
<label>Password <input name="password" type="password" autocomplete="current-password" required></label>
<button name="action" value="reviewer">Sign in to demo</button></form>`
    : ""
}
</main>
</html>`;

export class DagglerOAuthProvider implements OAuthServerProvider {
  private readonly refreshing = new Map<
    string,
    Promise<LinkedAccount | undefined>
  >();

  private readonly store: AuthStore;
  private readonly github: GitHubOAuth;
  private readonly issuer: URL;
  private readonly resource: URL;
  private readonly validRedirects: ReadonlySet<string>;
  private readonly runPolicyFingerprint: string;
  private readonly publishPolicyFingerprint: string | undefined;
  private readonly reviewerPasswordHash?: string;
  readonly scopesSupported: readonly string[];

  constructor(
    store: AuthStore,
    github: GitHubOAuth,
    issuer: URL,
    resource: URL,
    validRedirects: ReadonlySet<string>,
    sandboxRunAllowlist: readonly SandboxRunPolicy[],
    publishPolicy?: SandboxPublishPolicy,
    reviewerPasswordHash?: string,
  ) {
    if (reviewerPasswordHash && !base64url32.test(reviewerPasswordHash))
      throw new Error("Invalid reviewer password digest.");
    this.reviewerPasswordHash = reviewerPasswordHash;
    this.store = store;
    this.github = github;
    this.issuer = issuer;
    this.resource = resource;
    this.validRedirects = validRedirects;
    // Earlier grants authorized a narrower set of repositories.
    this.runPolicyFingerprint = digest(
      JSON.stringify(["repository-authorized-actions-v2", sandboxRunAllowlist]),
    );
    this.publishPolicyFingerprint = publishPolicy
      ? digest(JSON.stringify(publishPolicy))
      : undefined;
    this.scopesSupported = [
      DAGGLER_CI_READ_SCOPE,
      DAGGLER_CI_RUN_SCOPE,
      ...(this.publishPolicyFingerprint ? [DAGGLER_CI_PUBLISH_SCOPE] : []),
    ];
  }

  readonly clientsStore = {
    getClient: (clientId: string) => this.store.get("client", clientId),
    registerClient: (
      request: Omit<
        OAuthClientInformationFull,
        "client_id" | "client_id_issued_at"
      >,
    ) => {
      if (request.token_endpoint_auth_method !== "none")
        throw new InvalidClientMetadataError(
          request.token_endpoint_auth_method === undefined
            ? "DCR_METHOD_MISSING"
            : "DCR_METHOD_UNSUPPORTED",
        );
      if (
        request.redirect_uris.length === 0 ||
        request.redirect_uris.length > 5 ||
        request.redirect_uris.some(
          (redirect) => !this.validRedirects.has(redirect),
        )
      ) {
        throw new InvalidClientMetadataError("DCR_REDIRECT_NOT_ALLOWED");
      }
      const scopes = [
        ...new Set(request.scope?.split(" ") ?? [DAGGLER_CI_READ_SCOPE]),
      ];
      if (!scopes.every((scope) => this.scopesSupported.includes(scope))) {
        throw new InvalidClientMetadataError("DCR_SCOPE_UNSUPPORTED");
      }
      const client = {
        client_id: randomUUID(),
        client_id_issued_at: now(),
        redirect_uris: [...new Set(request.redirect_uris)],
        token_endpoint_auth_method: "none" as const,
        response_types: ["code"],
        grant_types: ["authorization_code", "refresh_token"],
        scope: scopes.join(" "),
      };
      this.store.set(
        "client",
        client.client_id,
        client,
        now() + 365 * 24 * 60 * 60,
      );
      return client;
    },
  };

  private effectiveScopes(grant: ScopedGrant): string[] {
    // Older persisted grants preceded sandbox actions and authorized read only.
    return (grant.scopes ?? [DAGGLER_CI_READ_SCOPE]).filter(
      (scope) =>
        scope === DAGGLER_CI_READ_SCOPE ||
        (scope === DAGGLER_CI_RUN_SCOPE &&
          grant.runPolicyFingerprint === this.runPolicyFingerprint) ||
        (scope === DAGGLER_CI_PUBLISH_SCOPE &&
          this.publishPolicyFingerprint !== undefined &&
          grant.publishPolicyFingerprint === this.publishPolicyFingerprint),
    );
  }

  private matchesScopeConsent(grant: ScopedGrant) {
    return this.effectiveScopes(grant).length === (grant.scopes?.length ?? 1);
  }

  private matchesResource(resource: URL | undefined) {
    return this.resource.href === resource?.href;
  }

  private cookieName(state: string) {
    const prefix = this.issuer.protocol === "https:" ? "__Host-" : "";
    return `${prefix}daggler-${state}`;
  }

  private browserMatches(
    state: string,
    expectedHash: string,
    request: Request,
  ) {
    const cookiePrefix = `${this.cookieName(state)}=`;
    const cookie = request.headers.cookie
      ?.split(/; */)
      .find((value) => value.startsWith(cookiePrefix));
    const value = cookie?.slice(cookiePrefix.length);
    return Boolean(
      value &&
      base64url32.test(value) &&
      timingSafeEqual(Buffer.from(digest(value)), Buffer.from(expectedHash)),
    );
  }

  private cookieOptions() {
    return {
      path: "/",
      httpOnly: true,
      secure: this.issuer.protocol === "https:",
      sameSite: "lax" as const,
    };
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ) {
    if (!this.matchesResource(params.resource)) {
      throw new InvalidRequestError(
        "The resource must be the Daggler MCP endpoint.",
      );
    }
    if (
      !this.validRedirects.has(params.redirectUri) ||
      !client.redirect_uris.includes(params.redirectUri) ||
      !base64url32.test(params.codeChallenge)
    ) {
      throw new InvalidRequestError(
        "An approved redirect URI and S256 PKCE challenge are required.",
      );
    }
    const scopes = params.scopes?.length
      ? [...new Set(params.scopes)]
      : [DAGGLER_CI_READ_SCOPE];
    const registeredScopes = client.scope?.split(" ") ?? [
      DAGGLER_CI_READ_SCOPE,
    ];
    if (
      !scopes.every(
        (scope) =>
          this.scopesSupported.includes(scope) &&
          registeredScopes.includes(scope),
      )
    ) {
      throw new InvalidScopeError(
        "Request only scopes registered for this client and enabled by Daggler.",
      );
    }
    const state = opaque();
    const browser = opaque();
    this.store.set(
      "pending",
      state,
      {
        clientId: client.client_id,
        redirectUri: params.redirectUri,
        clientState: params.state,
        codeChallenge: params.codeChallenge,
        browserHash: digest(browser),
        scopes,
        runPolicyFingerprint: scopes.includes(DAGGLER_CI_RUN_SCOPE)
          ? this.runPolicyFingerprint
          : undefined,
        publishPolicyFingerprint: scopes.includes(DAGGLER_CI_PUBLISH_SCOPE)
          ? this.publishPolicyFingerprint
          : undefined,
      },
      now() + pendingLifetime,
    );
    res
      .cookie(this.cookieName(state), browser, {
        ...this.cookieOptions(),
        maxAge: pendingLifetime * 1000,
      })
      .set(
        "Content-Security-Policy",
        `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com ${new URL(params.redirectUri).origin}; frame-ancestors 'none'; base-uri 'none'`,
      )
      .set("Referrer-Policy", "no-referrer")
      .type("html")
      .send(
        consentPage(
          state,
          scopes,
          Boolean(
            this.reviewerPasswordHash && scopes.includes(DAGGLER_CI_READ_SCOPE),
          ),
        ),
      );
  }

  private returnToClient(
    res: Response,
    flow: { redirectUri: string; clientState?: string },
    parameters: Record<string, string>,
  ) {
    const url = new URL(flow.redirectUri);
    for (const [name, value] of Object.entries(parameters))
      url.searchParams.set(name, value);
    if (flow.clientState !== undefined)
      url.searchParams.set("state", flow.clientState);
    url.searchParams.set("iss", this.issuer.href);
    // Chromium applies the consent form's form-action to the entire redirect
    // chain. Start a fresh navigation to the validated client callback so a
    // connector can relay back to the marketplace without widening that policy.
    if (
      parameters.code &&
      res.req.method === "POST" &&
      res.req.accepts("json", "html") === "html"
    ) {
      res
        .set(
          "Content-Security-Policy",
          "default-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
        )
        .set("Refresh", "0; url=" + url.href)
        .type("html")
        .send(
          "<!doctype html><title>Daggler</title><p>Returning to the plugin…</p>",
        );
      return;
    }
    res.redirect(303, url.href);
  }

  consent(request: Request, res: Response) {
    const input = formSchema.safeParse(request.body);
    if (!input.success) {
      res.status(400).send("Invalid consent request.");
      return;
    }
    const { action, state } = input.data;
    const pending = this.store.get("pending", state);
    if (
      !pending ||
      pending.upstreamVerifier ||
      !this.matchesScopeConsent(pending) ||
      !this.browserMatches(state, pending.browserHash, request)
    ) {
      res
        .status(400)
        .send(
          "This consent request is no longer valid. Start again from the plugin.",
        );
      return;
    }
    if (action === "reviewer") {
      this.store.delete("pending", state);
      res.clearCookie(this.cookieName(state), this.cookieOptions());
      if (
        !this.reviewerPasswordHash ||
        !pending.scopes?.includes(DAGGLER_CI_READ_SCOPE) ||
        request.body.username !== "daggler-reviewer" ||
        typeof request.body.password !== "string" ||
        !timingSafeEqual(
          Buffer.from(digest(request.body.password)),
          Buffer.from(this.reviewerPasswordHash),
        )
      ) {
        res
          .status(403)
          .send(
            "Demo sign-in failed. Reopen the plugin connection to try again.",
          );
        return;
      }
      const connectionId = opaque();
      const code = opaque();
      this.store.transact(() => {
        this.store.set(
          "connection",
          connectionId,
          { reviewer: true, userId: null },
          now() + 3600,
        );
        this.store.set(
          "code",
          code,
          {
            clientId: pending.clientId,
            redirectUri: pending.redirectUri,
            codeChallenge: pending.codeChallenge,
            connectionId,
            scopes: [DAGGLER_CI_READ_SCOPE],
          },
          now() + 60,
        );
      });
      this.returnToClient(res, pending, { code });
      return;
    }
    const newState = opaque();
    const verifier = opaque();
    const browser = opaque();
    this.store.transact(() => {
      this.store.delete("pending", state);
      if (action === "connect") {
        this.store.set(
          "pending",
          newState,
          {
            ...pending,
            browserHash: digest(browser),
            upstreamVerifier: verifier,
          },
          now() + pendingLifetime,
        );
      }
    });
    res.clearCookie(this.cookieName(state), this.cookieOptions());
    if (action === "cancel") {
      this.returnToClient(res, pending, { error: "access_denied" });
      return;
    }
    res
      .cookie(this.cookieName(newState), browser, {
        ...this.cookieOptions(),
        maxAge: pendingLifetime * 1000,
      })
      .redirect(303, this.github.authorizationUrl(newState, verifier));
  }

  async callback(request: Request, res: Response) {
    const callback = new URL(request.originalUrl, this.issuer);
    const state = callback.searchParams.get("state");
    const pending =
      state && base64url32.test(state)
        ? this.store.get("pending", state)
        : undefined;
    if (
      !state ||
      !pending?.upstreamVerifier ||
      !this.matchesScopeConsent(pending) ||
      !this.browserMatches(state, pending.browserHash, request)
    ) {
      res
        .status(400)
        .send(
          "This GitHub sign-in request is no longer valid. Start again from the plugin.",
        );
      return;
    }
    this.store.delete("pending", state);
    res.clearCookie(this.cookieName(state), this.cookieOptions());
    try {
      const account = await this.github.exchange(
        callback,
        state,
        pending.upstreamVerifier,
      );
      const connectionId = opaque();
      const code = opaque();
      this.store.transact(() => {
        this.store.set(
          "connection",
          connectionId,
          account,
          now() + connectionLifetime,
        );
        this.store.set(
          "code",
          code,
          {
            clientId: pending.clientId,
            redirectUri: pending.redirectUri,
            codeChallenge: pending.codeChallenge,
            connectionId,
            scopes: pending.scopes,
            runPolicyFingerprint: pending.runPolicyFingerprint,
            publishPolicyFingerprint: pending.publishPolicyFingerprint,
          },
          now() + 60,
        );
      });
      this.returnToClient(res, pending, { code });
    } catch {
      this.returnToClient(res, pending, {
        error: "access_denied",
        error_description: "GitHub sign-in did not finish.",
      });
    }
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
  ) {
    const grant = this.store.get("code", code);
    if (!grant || grant.clientId !== client.client_id)
      throw new InvalidGrantError("Invalid authorization code.");
    return grant.codeChallenge;
  }

  private issue(grant: GrantReference, scopes: string[]): OAuthTokens {
    const issuedGrant = { ...grant, scopes };
    const accessToken = opaque();
    const refreshToken = opaque();
    const timestamp = now();
    this.store.set(
      "access",
      accessToken,
      issuedGrant,
      timestamp + accessLifetime,
    );
    this.store.set(
      "refresh",
      refreshToken,
      issuedGrant,
      timestamp + connectionLifetime,
    );
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: accessLifetime,
      refresh_token: refreshToken,
      scope: scopes.join(" "),
    };
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ) {
    return this.store.transact(() => {
      const grant = this.store.get("code", code);
      if (
        !grant ||
        !this.matchesResource(resource) ||
        grant.clientId !== client.client_id ||
        grant.redirectUri !== redirectUri ||
        !this.matchesScopeConsent(grant) ||
        !this.store.get("connection", grant.connectionId)
      )
        throw new InvalidGrantError("Invalid authorization code or resource.");
      this.store.delete("code", code);
      return this.issue(
        {
          clientId: grant.clientId,
          connectionId: grant.connectionId,
          runPolicyFingerprint: grant.runPolicyFingerprint,
          publishPolicyFingerprint: grant.publishPolicyFingerprint,
        },
        this.effectiveScopes(grant),
      );
    });
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    token: string,
    scopes?: string[],
    resource?: URL,
  ) {
    if (resource && !this.matchesResource(resource))
      throw new InvalidGrantError("Invalid resource.");
    const fresh = this.store.transact(() => {
      const used = this.store.get("usedRefresh", token);
      if (used?.clientId === client.client_id) {
        this.store.delete("connection", used.connectionId);
        return undefined;
      }
      const grant = this.store.get("refresh", token);
      if (
        !grant ||
        grant.clientId !== client.client_id ||
        !this.store.get("connection", grant.connectionId)
      )
        return undefined;
      const currentlyGranted = this.effectiveScopes(grant);
      const requested = scopes ? [...new Set(scopes)] : currentlyGranted;
      if (!currentlyGranted.length) return undefined;
      if (
        !requested.length ||
        !requested.every((scope) => currentlyGranted.includes(scope))
      ) {
        throw new InvalidScopeError(
          "A refresh cannot add scopes. Start a new authorization flow.",
        );
      }
      this.store.delete("refresh", token);
      this.store.set("usedRefresh", token, grant, now() + connectionLifetime);
      return this.issue(grant, requested);
    });
    if (!fresh) throw new InvalidGrantError("Invalid refresh token.");
    return fresh;
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const grant = base64url32.test(token)
      ? this.store.get("access", token)
      : undefined;
    const scopes = grant ? this.effectiveScopes(grant) : [];
    const account = grant && this.store.get("connection", grant.connectionId);
    if (!grant || !scopes.length || !account) {
      throw new InvalidTokenError(
        "The Daggler access token is invalid or expired.",
      );
    }
    return {
      ...("reviewer" in account && {
        extra: { reviewerSession: grant.connectionId },
      }),
      token,
      clientId: grant.clientId,
      scopes,
      resource: this.resource,
    };
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ) {
    const grant =
      this.store.get("access", request.token) ??
      this.store.get("refresh", request.token) ??
      this.store.get("usedRefresh", request.token);
    if (grant?.clientId === client.client_id) {
      this.store.delete("connection", grant.connectionId);
    }
  }

  revokeGitHubUser(userId: number) {
    this.store.deleteAccount(userId);
  }

  async githubIdentity(
    auth: AuthInfo | undefined,
  ): Promise<GitHubIdentity | undefined> {
    return (await this.githubSubscriptionGrant(auth))?.identity;
  }

  async githubRunIdentity(
    auth: AuthInfo | undefined,
  ): Promise<GitHubIdentity | undefined> {
    return (await this.identityForScope(auth, DAGGLER_CI_RUN_SCOPE))?.identity;
  }

  githubSubscriptionGrant(auth: AuthInfo | undefined) {
    return this.identityForScope(auth, DAGGLER_CI_READ_SCOPE);
  }

  githubPublishGrant(auth: AuthInfo | undefined) {
    return this.identityForScope(auth, DAGGLER_CI_PUBLISH_SCOPE);
  }

  private async identityForScope(auth: AuthInfo | undefined, scope: string) {
    if (!auth?.scopes.includes(scope) || !this.matchesResource(auth.resource))
      return;
    const grant = this.store.get("access", auth.token);
    if (
      !grant ||
      grant.clientId !== auth.clientId ||
      !this.effectiveScopes(grant).includes(scope)
    )
      return;
    const id = grant.connectionId;
    const identity = await this.githubIdentityForGrant(id);
    return identity && { id, identity };
  }

  async githubIdentityForGrant(
    id: string,
  ): Promise<GitHubIdentity | undefined> {
    if (!base64url32.test(id)) return;
    const account = this.store.get("connection", id);
    if (!account || "reviewer" in account) return;
    let current: LinkedAccount | undefined = account;
    if (account.accessExpiresAt && account.accessExpiresAt <= now() + 60) {
      let refresh = this.refreshing.get(id);
      if (!refresh) {
        refresh = this.refreshAccount(id, account).finally(() =>
          this.refreshing.delete(id),
        );
        this.refreshing.set(id, refresh);
      }
      current = await refresh;
    }
    if (current) {
      return {
        userId: current.userId,
        login: current.login,
        accessToken: current.accessToken,
      };
    }
  }

  private async refreshAccount(id: string, previous: LinkedAccount) {
    if (
      !previous.refreshToken ||
      (previous.refreshExpiresAt && previous.refreshExpiresAt <= now())
    )
      return;
    try {
      const next = await this.github.refresh(previous.refreshToken);
      const account = {
        ...next,
        userId: previous.userId,
        login: previous.login,
      };
      return this.store.update("connection", id, account) ? account : undefined;
    } catch {
      return undefined;
    }
  }
}
