import { createHash, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createDagglerAuth,
  createDagglerAuthFromEnv,
} from "../src/auth/index.ts";
import type { SandboxRunPolicy } from "../src/run-actions/policy.ts";
import { AuthStore, now, opaque } from "../src/auth/storage.ts";

test("OAuth links the GitHub user through consent and PKCE and keeps GitHub credentials server-side", async (context) => {
  const temporary = await mkdtemp(join(tmpdir(), "daggler-oauth-"));
  const databasePath = join(temporary, "oauth.sqlite");
  const secureRedirect =
    "https://chatgpt.com/connector_platform_oauth_redirect";
  const githubAccessToken = "ghu_test_only";
  const githubRefreshToken = "ghr_test_only";
  const refreshedAccessToken = "ghu_refreshed_test_only";
  let refreshes = 0;
  let exchanged = 0;
  let nonceDigest: string | undefined;
  let active: ReturnType<typeof createDagglerAuth>;
  const server = createServer((request, response) => {
    if (!active.handle(request, response)) response.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  assert.ok(address && typeof address !== "string");
  const local = `http://127.0.0.1:${address.port}`;
  const resource = `${local}/mcp`;
  const issuer = `${local}/`;
  const encryptionKey = randomBytes(32);
  const form = (values: Record<string, string>, cookie?: string) => ({
    method: "POST",
    body: new URLSearchParams(values),
    headers: cookie ? { cookie } : undefined,
    redirect: "manual" as const,
  });

  function configureAuth(
    sandboxRunAllowlist: readonly SandboxRunPolicy[] = [],
  ) {
    return createDagglerAuth({
      origin: local,
      clientId: "test-github-client",
      clientSecret: "test-github-secret",
      databasePath,
      encryptionKey,
      sandboxRunAllowlist,
      request: async (input, init) => {
        if (String(input) === "https://github.com/login/oauth/access_token") {
          const form = new URLSearchParams(String(init?.body));
          assert.equal(form.get("client_secret"), "test-github-secret");
          if (form.get("grant_type") === "refresh_token") {
            assert.equal(form.get("refresh_token"), githubRefreshToken);
            refreshes++;
            return Response.json({
              token_type: "bearer",
              access_token: refreshedAccessToken,
              expires_in: 28800,
              refresh_token: "ghr_rotated_test_only",
              refresh_token_expires_in: 15900000,
              scope: "",
            });
          }

          assert.equal(
            form.get("redirect_uri"),
            `${local}/oauth/github/callback`,
          );
          assert.equal(form.get("code"), "valid-upstream-code");
          assert.equal(challenge(form.get("code_verifier")!), nonceDigest);
          exchanged++;
          return Response.json({
            token_type: "bearer",
            access_token: githubAccessToken,
            expires_in: 1,
            refresh_token: githubRefreshToken,
            refresh_token_expires_in: 15900000,
            scope: "",
          });
        }
        assert.equal(String(input), "https://api.github.com/user");
        assert.equal(
          new Headers(init?.headers).get("authorization"),
          `Bearer ${githubAccessToken}`,
        );
        return Response.json({ id: 730, login: "demo-user" });
      },
    });
  }
  active = configureAuth();
  context.after(async () => {
    active.close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(temporary, { recursive: true, force: true });
  });

  const metadata = await fetch(
    `${local}/.well-known/oauth-authorization-server`,
  ).then((r) => r.json());
  assert.equal(metadata.issuer, issuer);
  assert.equal(metadata.authorization_response_iss_parameter_supported, true);
  assert.deepEqual(metadata.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(metadata.scopes_supported, ["ci:read", "ci:run"]);
  const protectedResource = await fetch(active.resourceMetadataUrl).then((r) =>
    r.json(),
  );
  assert.equal(protectedResource.resource, resource);
  assert.deepEqual(protectedResource.authorization_servers, [issuer]);
  assert.deepEqual(protectedResource.scopes_supported, ["ci:read", "ci:run"]);

  function register(redirect: string, scope?: string) {
    return fetch(metadata.registration_endpoint, {
      method: "POST",
      body: JSON.stringify({
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
        scope,
      }),
      headers: { "content-type": "application/json" },
    });
  }
  const otherRedirect = await register("https://local.example/callback");
  assert.equal(otherRedirect.status, 400);
  assert.equal(
    (await otherRedirect.json()).error_description,
    "DCR_REDIRECT_NOT_ALLOWED",
  );
  for (const [method, reason] of [
    [undefined, "DCR_METHOD_MISSING"],
    ["unrecognized", "DCR_METHOD_UNSUPPORTED"],
  ] as const) {
    const rejected = await fetch(metadata.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [secureRedirect],
        token_endpoint_auth_method: method,
      }),
    });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error_description, reason);
  }
  assert.equal((await register(secureRedirect, "ci:run")).status, 201);
  assert.equal((await register(secureRedirect, "ci:publish")).status, 400);
  const registered = await register(secureRedirect);
  assert.equal(registered.status, 201);
  const { client_id: clientId } = await registered.json();
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: secureRedirect,
    response_type: "code",
    code_challenge: challenge(verifier),
    code_challenge_method: "S256",
    state: "mcp-state",
    resource,
  });

  const wrongResource = new URLSearchParams(query);
  wrongResource.set("resource", `${local}/other`);
  const denied = await fetch(`${local}/authorize?${wrongResource}`, {
    redirect: "manual",
  });
  const denial = new URL(denied.headers.get("location")!);
  assert.equal(denial.searchParams.get("iss"), issuer);
  assert.equal(denial.searchParams.get("error"), "invalid_request");

  const review = await fetch(`${local}/authorize?${query}`);
  assert.equal(review.status, 200);
  assert.match(
    review.headers.get("content-security-policy") ?? "",
    /form-action 'self' https:\/\/github\.com https:\/\/chatgpt\.com;/,
  );
  const reviewPage = await review.text();
  assert.match(reviewPage, /Connect GitHub to Daggler/);
  const state = /name="state" type="hidden" value="([^"]+)"/.exec(
    reviewPage,
  )![1];
  const consentCookie = review.headers.getSetCookie()[0].split(";")[0];
  assert.equal(
    (await fetch(`${local}/oauth/consent`, form({ state, action: "connect" })))
      .status,
    400,
  );
  const consent = await fetch(
    `${local}/oauth/consent`,
    form({ state, action: "connect" }, consentCookie),
  );
  const upstream = new URL(consent.headers.get("location")!);
  assert.equal(upstream.origin, "https://github.com");
  assert.equal(upstream.searchParams.get("code_challenge_method"), "S256");
  nonceDigest = upstream.searchParams.get("code_challenge")!;
  const cookie = consent.headers.getSetCookie()[1].split(";")[0];
  const callbackUrl = new URL("/oauth/github/callback", local);
  callbackUrl.search = new URLSearchParams({
    code: "valid-upstream-code",
    iss: "https://github.com/login/oauth",
    state: upstream.searchParams.get("state")!,
  }).toString();
  assert.equal((await fetch(callbackUrl, { redirect: "manual" })).status, 400);
  const callback = await fetch(callbackUrl, {
    headers: { cookie },
    redirect: "manual",
  });
  assert.equal(callback.status, 303);
  const result = new URL(callback.headers.get("location")!);
  assert.equal(result.origin, "https://chatgpt.com");
  assert.equal(result.searchParams.get("iss"), issuer);
  assert.equal(result.searchParams.get("state"), "mcp-state");
  const code = result.searchParams.get("code");
  assert.ok(code, result.href);
  assert.equal(exchanged, 1);
  assert.equal(
    (await fetch(callbackUrl, { headers: { cookie }, redirect: "manual" }))
      .status,
    400,
  );

  const exchange = (codeVerifier: string, audience: string) =>
    fetch(
      metadata.token_endpoint,
      form({
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        code_verifier: codeVerifier,
        redirect_uri: secureRedirect,
        resource: audience,
      }),
    );
  assert.equal(
    (await exchange(randomBytes(32).toString("base64url"), resource)).status,
    400,
  );
  assert.equal((await exchange(verifier, `${local}/other`)).status, 400);
  const tokens = await exchange(verifier, resource).then((r) => r.json());
  assert.equal(tokens.scope, "ci:read");
  assert.doesNotMatch(JSON.stringify(tokens), /ghu_|ghr_/);
  active.close();
  active = configureAuth();
  const identity = {
    userId: 730,
    login: "demo-user",
    accessToken: refreshedAccessToken,
  };
  assert.deepEqual(
    await Promise.all([
      active.authenticate(`Bearer ${tokens.access_token}`),
      active.authenticate(`Bearer ${tokens.access_token}`),
    ]),
    [identity, identity],
  );
  assert.equal(refreshes, 1);
  const verified = await active.verifyAccessToken(tokens.access_token);
  const subscriptionGrant = await active.githubSubscriptionGrant(verified);
  assert.deepEqual(subscriptionGrant?.identity, identity);
  assert.ok(subscriptionGrant?.id);
  assert.deepEqual(
    await active.githubIdentityForGrant(subscriptionGrant.id),
    identity,
  );

  const refresh = () =>
    fetch(
      metadata.token_endpoint,
      form({
        grant_type: "refresh_token",
        client_id: clientId,
        refresh_token: tokens.refresh_token,
        resource,
      }),
    );
  const rotated = await refresh().then((r) => r.json());
  assert.ok(rotated.refresh_token);
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);
  assert.equal((await refresh()).status, 400);
  // RFC 6749 §10.5: replaying a used authorization code returns 400 and revokes the grant.
  assert.equal((await exchange(verifier, resource)).status, 400);
  assert.equal(
    await active.githubIdentityForGrant(subscriptionGrant.id),
    undefined,
  );
  assert.equal(
    await active.authenticate(`Bearer ${rotated.access_token}`),
    undefined,
  );
  assert.equal(
    await active.authenticate(`Bearer ${githubAccessToken}`),
    undefined,
  );

  const bytes = Buffer.concat([
    await readFile(databasePath),
    await readFile(`${databasePath}-wal`),
  ]);
  assert.equal(bytes.includes(githubAccessToken), false);
  assert.equal(bytes.includes(githubRefreshToken), false);

  await context.test(
    "legacy run grants keep reads without gaining repository-wide write consent",
    async () => {
      const store = new AuthStore(databasePath, encryptionKey);
      const connectionId = opaque();
      const legacyAccessToken = opaque();
      const legacyRunOnlyToken = opaque();
      const expires = now() + 600;
      const legacyGrant = {
        clientId,
        connectionId,
        scopes: ["ci:read", "ci:run"],
        sandboxPolicyFingerprint: "legacy-policy",
      };
      try {
        store.set("connection", connectionId, identity, expires);
        store.set("access", legacyAccessToken, legacyGrant, expires);
        store.set(
          "access",
          legacyRunOnlyToken,
          { ...legacyGrant, scopes: ["ci:run"] },
          expires,
        );
      } finally {
        store.close();
      }
      const verified = await active.verifyAccessToken(legacyAccessToken);
      assert.deepEqual(verified.scopes, ["ci:read"]);
      assert.deepEqual(await active.githubIdentity(verified), identity);
      assert.equal(await active.githubRunIdentity(verified), undefined);
      await assert.rejects(
        active.verifyAccessToken(legacyRunOnlyToken),
        /invalid or expired/,
      );
    },
  );

  await context.test(
    "GitHub Actions run permission requires explicit consent and resists scope expansion",
    async () => {
      const policy: SandboxRunPolicy = {
        owner: "example",
        repo: "test-workflows",
        repositoryId: 42,
        workflowId: 4,
        ref: "sandbox",
        headSha: "a".repeat(40),
        rerun: true,
      };
      active.close();
      active = configureAuth([policy]);

      const discovery = await fetch(
        `${local}/.well-known/oauth-authorization-server`,
      ).then((r) => r.json());
      assert.deepEqual(discovery.scopes_supported, ["ci:read", "ci:run"]);
      assert.deepEqual(
        (await fetch(active.resourceMetadataUrl).then((r) => r.json()))
          .scopes_supported,
        ["ci:read", "ci:run"],
      );

      const promotion = new URLSearchParams(query);
      promotion.set("scope", "ci:run");
      const unregistered = await fetch(`${local}/authorize?${promotion}`, {
        redirect: "manual",
      });
      assert.equal(
        new URL(unregistered.headers.get("location")!).searchParams.get(
          "error",
        ),
        "invalid_scope",
      );

      const bothScopesClient = await register(
        secureRedirect,
        "ci:read ci:run",
      ).then((r) => r.json());
      assert.equal(bothScopesClient.scope, "ci:read ci:run");
      async function link(client: string, scope?: string) {
        const verifier = randomBytes(32).toString("base64url");
        const start = new URLSearchParams(query);
        start.set("client_id", client);
        start.set("code_challenge", challenge(verifier));
        if (scope) start.set("scope", scope);
        const consentPage = await fetch(`${local}/authorize?${start}`);
        assert.equal(consentPage.status, 200);
        const review = await consentPage.text();
        const state = /name="state" type="hidden" value="([^"]+)"/.exec(
          review,
        )![1];
        const accepted = await fetch(
          `${local}/oauth/consent`,
          form(
            { state, action: "connect" },
            consentPage.headers.getSetCookie()[0].split(";")[0],
          ),
        );
        const githubAuth = new URL(accepted.headers.get("location")!);
        nonceDigest = githubAuth.searchParams.get("code_challenge")!;
        const callback = new URL("/oauth/github/callback", local);
        callback.search = new URLSearchParams({
          code: "valid-upstream-code",
          iss: "https://github.com/login/oauth",
          state: githubAuth.searchParams.get("state")!,
        }).toString();
        const linked = await fetch(callback, {
          headers: { cookie: accepted.headers.getSetCookie()[1].split(";")[0] },
          redirect: "manual",
        });
        const code = new URL(linked.headers.get("location")!).searchParams.get(
          "code",
        );
        assert.ok(code);
        const exchange = await fetch(
          metadata.token_endpoint,
          form({
            grant_type: "authorization_code",
            client_id: client,
            code,
            code_verifier: verifier,
            redirect_uri: secureRedirect,
            resource,
          }),
        );
        assert.equal(exchange.status, 200);
        return { review, tokens: await exchange.json() };
      }

      async function refresh(
        userToken: string,
        client: string,
        scope?: string,
      ) {
        const body = {
          grant_type: "refresh_token",
          client_id: client,
          refresh_token: userToken,
          resource,
          ...(scope ? { scope } : {}),
        };
        return fetch(metadata.token_endpoint, form(body));
      }

      const defaultGrant = await link(bothScopesClient.client_id);
      assert.equal(defaultGrant.tokens.scope, "ci:read");
      assert.doesNotMatch(defaultGrant.review, /GitHub Actions run approvals/);
      const upgrade = await refresh(
        defaultGrant.tokens.refresh_token,
        bothScopesClient.client_id,
        "ci:read ci:run",
      );
      assert.equal(upgrade.status, 400);
      assert.equal((await upgrade.json()).error, "invalid_scope");
      const stillRead = await refresh(
        defaultGrant.tokens.refresh_token,
        bothScopesClient.client_id,
      );
      assert.equal((await stillRead.json()).scope, "ci:read");

      const runOnlyClient = await register(secureRedirect, "ci:run").then((r) =>
        r.json(),
      );
      const runGrant = await link(runOnlyClient.client_id, "ci:run");
      assert.equal(runGrant.tokens.scope, "ci:run");
      assert.match(runGrant.review, /installed GitHub App have write access/);
      assert.match(runGrant.review, /reruns and manual runs/);
      assert.doesNotMatch(runGrant.review, /example\/test-workflows/);
      assert.doesNotMatch(runGrant.review, new RegExp(policy.headSha));
      assert.match(runGrant.review, /separate confirmation/);
      assert.doesNotMatch(
        runGrant.review,
        /read workflows, runs, and job logs/,
      );
      const runAuth = await active.verifyAccessToken(
        runGrant.tokens.access_token,
      );
      assert.deepEqual(runAuth.scopes, ["ci:run"]);
      assert.equal(await active.githubIdentity(runAuth), undefined);
      assert.deepEqual(await active.githubRunIdentity(runAuth), identity);

      const both = await link(bothScopesClient.client_id, "ci:read ci:run");
      assert.equal(both.tokens.scope, "ci:read ci:run");
      const downscoped = await refresh(
        both.tokens.refresh_token,
        bothScopesClient.client_id,
        "ci:read",
      ).then((r) => r.json());
      assert.equal(downscoped.scope, "ci:read");
      const existingRead = await active.verifyAccessToken(
        downscoped.access_token,
      );
      assert.equal(
        await active.githubRunIdentity({ ...existingRead, scopes: ["ci:run"] }),
        undefined,
      );
      assert.equal(
        (
          await refresh(
            downscoped.refresh_token,
            bothScopesClient.client_id,
            "ci:run",
          )
        ).status,
        400,
      );

      active.close();
      active = configureAuth([{ ...policy, headSha: "b".repeat(40) }]);
      await assert.rejects(
        active.verifyAccessToken(runGrant.tokens.access_token),
        /invalid or expired/,
      );
      const existingBoth = await active.verifyAccessToken(
        both.tokens.access_token,
      );
      assert.deepEqual(existingBoth.scopes, ["ci:read"]);
      assert.equal(await active.githubRunIdentity(existingBoth), undefined);
      assert.equal(
        (await refresh(runGrant.tokens.refresh_token, runOnlyClient.client_id))
          .status,
        400,
      );
    },
  );
});

function challenge(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}

test("the configured marketplace callback adds one exact URI alongside existing clients", async () => {
  const stable = "https://chatgpt.com/connector_platform_oauth_redirect";
  const market = "https://chatgpt.com/connector/oauth/test-listing";
  const other = "https://client.example/callback";
  const auth = createDagglerAuthFromEnv({
    DAGGLER_PUBLIC_URL: "https://daggler.example",
    DAGGLER_AUTH_KEY: randomBytes(32).toString("base64url"),
    DAGGLER_AUTH_DB: ":memory:",
    DAGGLER_GITHUB_CLIENT_ID: "test",
    DAGGLER_GITHUB_CLIENT_SECRET: "test",
    DAGGLER_OAUTH_REDIRECT_URIS: other,
    DAGGLER_MARKETPLACE_REDIRECT_URI: market,
  });
  assert.ok(auth);
  const server = createServer((req, res) => {
    if (!auth.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    for (const [uri, status] of [
      [market, 201],
      [stable, 201],
      [other, 201],
      [market + "-different", 400],
    ] as const) {
      const reply = await fetch(
        "http://127.0.0.1:" + address.port + "/register",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            redirect_uris: [uri],
            token_endpoint_auth_method: "none",
          }),
        },
      );
      assert.equal(reply.status, status);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    auth.close();
  }
});
