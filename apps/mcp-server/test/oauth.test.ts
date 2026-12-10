import { createHash, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDagglerAuth } from "../src/auth/index.ts";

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

  function configureAuth() {
    return createDagglerAuth({
      origin: local,
      clientId: "test-github-client",
      clientSecret: "test-github-secret",
      databasePath,
      encryptionKey,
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
  const protectedResource = await fetch(active.resourceMetadataUrl).then((r) =>
    r.json(),
  );
  assert.equal(protectedResource.resource, resource);
  assert.deepEqual(protectedResource.authorization_servers, [issuer]);

  function register(redirect: string) {
    return fetch(metadata.registration_endpoint, {
      method: "POST",
      body: JSON.stringify({
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
      }),
      headers: { "content-type": "application/json" },
    });
  }
  assert.equal((await register("https://local.example/callback")).status, 400);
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
    scope: "ci:read",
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
  assert.equal((await exchange(verifier, resource)).status, 400);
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
});

function challenge(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}
