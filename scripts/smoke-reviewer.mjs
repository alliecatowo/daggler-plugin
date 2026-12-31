import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { createDagglerAuth } from "../apps/mcp-server/dist/auth/index.js";
import { digest } from "../apps/mcp-server/dist/auth/storage.js";

// A connector callback can redirect again to a different marketplace origin.
// Exercising both hops in Chromium catches form-action failures invisible to fetch.
const servers = [];
async function listen(handler) {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

const browser = await chromium.launch();
let auth;
try {
  const marketplace = await listen((_req, res) => res.end("Connected"));
  let callback;
  const relay = await listen((req, res) => {
    if (req.url.startsWith("/callback?")) {
      callback = new URL(req.url, relay);
      res.writeHead(302, { Location: marketplace }).end();
    } else res.writeHead(404).end();
  });
  const redirect = relay + "/callback";
  const origin = await listen((req, res) => {
    if (!auth.handle(req, res)) res.writeHead(404).end();
  });
  const password = randomBytes(32).toString("base64url");
  auth = createDagglerAuth({
    origin,
    clientId: "test",
    clientSecret: "test",
    databasePath: ":memory:",
    encryptionKey: randomBytes(32),
    redirectUris: [redirect],
    reviewerPasswordHash: digest(password),
    request: async () => {
      throw Error("Unexpected upstream OAuth");
    },
  });
  const registration = await fetch(origin + "/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
    }),
  });
  assert.ok(registration.ok);
  const { client_id } = await registration.json();
  const verifier = randomBytes(32).toString("base64url");
  const resource = origin + "/mcp";
  const state = "review & return";
  const query = new URLSearchParams({
    client_id,
    redirect_uri: redirect,
    response_type: "code",
    code_challenge: digest(verifier),
    code_challenge_method: "S256",
    scope: "ci:read",
    resource,
    state,
  });
  const page = await browser.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  await page.goto(origin + "/authorize?" + query);
  await page.getByLabel("Username").fill("daggler-reviewer");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in to demo" }).click();
  await page.waitForURL(marketplace + "/", { timeout: 5000 });
  assert.equal(callback.searchParams.get("state"), state);
  assert.equal(callback.searchParams.get("iss"), origin + "/");
  assert.deepEqual(
    pageErrors,
    [],
    `Unexpected page errors: ${pageErrors.join("; ")}`,
  );
  assert.deepEqual(
    consoleErrors,
    [],
    `Unexpected console errors: ${consoleErrors.join("; ")}`,
  );
  const token = await fetch(origin + "/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id,
      grant_type: "authorization_code",
      code: callback.searchParams.get("code"),
      code_verifier: verifier,
      redirect_uri: redirect,
      resource,
    }),
  });
  assert.ok(token.ok);
  const result = await token.json();
  assert.equal(result.scope, "ci:read");
  const info = await auth.verifyAccessToken(result.access_token);
  assert.equal(await auth.githubIdentity(info), undefined);
  console.log("Reviewer callback and read-only token exchange passed");
} finally {
  const results = await Promise.allSettled([
    browser.close(),
    ...servers.map((server) => {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    }),
    Promise.resolve().then(() => auth?.close()),
  ]);
  const failed = results.find((result) => result.status === "rejected");
  if (failed && failed.status === "rejected") {
    console.error("Cleanup error:", failed.reason);
    process.exitCode = 1;
  }
}
