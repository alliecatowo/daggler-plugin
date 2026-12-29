import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { sign } from "@octokit/webhooks-methods";
import { EventStore } from "../src/events/store.ts";
import {
  createGitHubWebhookHandler,
  type GitHubReceipt,
} from "../src/github/webhooks.ts";

const secret = "event-test-key-for-octokit-verifier";
const sha = "0123456789abcdef0123456789abcdef01234567";
const now = new Date("2026-12-10T00:00:00Z");
const repo = { id: 14, owner: { login: "acme" }, name: "pipeline" };
const receiptId = "12345678-1234-1234-1234-123456789abd";
const receipt: GitHubReceipt = {
  deliveryId: receiptId,
  installationId: 42,
  receivedAt: now.toISOString(),
  event: {
    eventId: "evt_gh_14_101_2_completed",
    name: "ci.run.completed",
    timestamp: now.toISOString(),
    cursor: null,
    data: {
      repository: { owner: "acme", name: "pipeline" },
      repositoryId: 14,
      workflowId: 11,
      runId: 101,
      attempt: 2,
      jobId: null,
      status: "completed",
      conclusion: "failure",
      headSha: sha,
    },
  },
};

test("validates raw GitHub webhook signatures and persists only one normalized receipt", async (context) => {
  const store = new EventStore(":memory:", Buffer.alloc(32, 3));
  context.after(() => store.close());
  const received: GitHubReceipt[] = [];
  const revoked: number[] = [];
  const handler = createGitHubWebhookHandler({
    secret,
    now: () => now,
    onReceipt(event) {
      received.push(event);
      return store.record(event, Number(now));
    },
    onRevoked(id) {
      revoked.push(id);
    },
  });
  const server = createServer((req, res) => {
    void handler(req, res).catch(() => res.writeHead(500).end());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/webhooks/github`;
  const body = JSON.stringify(
    {
      action: "completed",
      installation: { id: 42 },
      repository: repo,
      workflow_run: {
        id: 101,
        run_attempt: 2,
        workflow_id: 11,
        head_sha: sha,
        status: "completed",
        conclusion: "failure",
        updated_at: now.toISOString(),
        ignored: "This field must never reach the event",
      },
    },
    null,
    2,
  );
  const headers = {
    "X-GitHub-Event": "workflow_run",
    "X-GitHub-Delivery": receiptId,
    "X-Hub-Signature-256": await sign(secret, body),
    "Content-Type": "application/json",
  };

  assert.equal(
    (await fetch(url, { method: "POST", headers, body: `${body} ` })).status,
    401,
  );
  assert.deepEqual(received, []);
  assert.equal(
    (await fetch(url, { method: "POST", headers, body })).status,
    202,
  );
  assert.deepEqual(received, [receipt]);
  assert.equal(
    (await fetch(url, { method: "POST", headers, body })).status,
    200,
  );
  assert.equal((await fetch(url, { method: "GET" })).status, 405);

  const revocation = JSON.stringify({ action: "revoked", sender: { id: 5 } });
  const response = await fetch(url, {
    method: "POST",
    body: revocation,
    headers: {
      ...headers,
      "X-GitHub-Event": "github_app_authorization",
      "X-Hub-Signature-256": await sign(secret, revocation),
      "X-GitHub-Delivery": "12345678-1234-1234-1234-123456789abc",
    },
  });
  assert.equal(response.status, 204);
  assert.deepEqual(revoked, [5]);
});

test("queues matching attempts, retains retry IDs and ignores an older started event", () => {
  const store = new EventStore(":memory:", Buffer.alloc(32, 3));
  try {
    const base = {
      id: "sub_test",
      userId: 5,
      grantId: "unexposed-grant",
      event: "ci.run.completed" as const,
      repositoryId: 14,
      args: { owner: "acme", repo: "pipeline", runId: 101, attempt: 2 },
      url: "https://chatgpt.com/events/callback",
      secret: "unexposed-key",
      expires: Number(now) + 60_000,
    };
    assert.ok(store.setSubscription(base, Number(now)));
    assert.deepEqual(store.subscription(base.id), base);
    assert.ok(
      store.setSubscription(
        { ...base, id: "sub_other", args: { ...base.args, attempt: 3 } },
        Number(now),
      ),
    );
    assert.ok(
      store.setSubscription(
        { ...base, id: "sub_earlier", event: "ci.run.started" },
        Number(now),
      ),
    );
    assert.ok(store.record(receipt, Number(now)));
    assert.equal(
      store.record(
        { ...receipt, deliveryId: "another-provider-delivery" },
        Number(now),
      ),
      false,
    );
    assert.deepEqual(store.claim(Number(now)), {
      subscriptionId: base.id,
      attempt: 1,
      event: receipt.event,
    });
    assert.ok(
      store.record(
        {
          ...receipt,
          deliveryId: "late-start",
          event: {
            ...receipt.event,
            eventId: "late-event",
            name: "ci.run.started",
          },
        },
        Number(now) + 1,
      ),
    );
    assert.equal(store.claim(Number(now) + 10), undefined);
    // Active 30s claim lease prevents duplicate delivery while in flight.
    assert.equal(store.claim(Number(now) + 1_000), undefined);
    store.reschedule(receipt.event.eventId, base.id, 1, Number(now));
    assert.equal(store.claim(Number(now) + 1_999), undefined);
    assert.deepEqual(store.claim(Number(now) + 2_000), {
      subscriptionId: base.id,
      attempt: 2,
      event: receipt.event,
    });
    store.recordCallbackStatus(
      receipt.event.eventId,
      base,
      200,
      Number(now) + 2_000,
    );
    store.settle(receipt.event.eventId, base.id);
    assert.equal(store.claim(Number(now) + 10_000), undefined);
    assert.equal(
      store.getReceipt(receipt.event.eventId, 20, base.userId),
      undefined,
    );
    assert.deepEqual(
      store.getReceipt(receipt.event.eventId, base.repositoryId, 99)?.callbacks,
      [],
    );
    assert.deepEqual(
      store.getReceipt(receipt.event.eventId, base.repositoryId, base.userId)
        ?.callbacks,
      [
        {
          accepted: true,
          status: 200,
          observedAt: new Date(Number(now) + 2_000).toISOString(),
          attempts: 2,
        },
      ],
    );
  } finally {
    store.close();
  }
});

test("MCP wire subscribes, verifies the callback, dispatches a signed event, and unsubscribes", async (context) => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } =
    await import("@modelcontextprotocol/sdk/inMemory.js");
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { Webhook } = await import("standardwebhooks");
  const { z } = await import("zod");
  const { createCiEvents } = await import("../src/events/index.ts");

  const webhookSecret = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
  const callback = "https://connectors.api.openai.com/webhook/mcp-events/test";
  const identities = { userId: 5, accessToken: "mock-ghu-token" };
  const successful: unknown[] = [];
  let incomingCapability: unknown;
  let verificationCount = 0;
  let grantAllowed = true;
  let deliveryGrantChecks = 0;
  let resolveEvent: () => void;
  let resolveRevocationCheck: () => void;
  const delivered = new Promise<void>((resolve) => {
    resolveEvent = resolve;
  });
  const revalidatedRevokedGrant = new Promise<void>((resolve) => {
    resolveRevocationCheck = resolve;
  });

  const events = createCiEvents({
    databasePath: ":memory:",
    encryptionKey: Buffer.alloc(32, 1),
    githubSecret: secret,
    resourceMetadataUrl: new URL(
      "https://mcp.example.test/.well-known/oauth-protected-resource/mcp",
    ),
    githubSubscriptionGrant: async (auth) =>
      auth?.token === "app-token"
        ? { id: "grant-id", identity: identities }
        : undefined,
    githubIdentityForGrant: async (id) => {
      deliveryGrantChecks += 1;
      assert.equal(id, "grant-id");
      if (!grantAllowed) resolveRevocationCheck();
      return grantAllowed ? identities : undefined;
    },
    revokeGitHubUser: () => {},
    githubFetch: async (url, options) => {
      const { pathname } = new URL(String(url));
      assert.equal(
        new Headers(options?.headers).get("Authorization"),
        "token mock-ghu-token",
      );
      let response;
      if (pathname === "/user/installations") {
        response = Response.json({
          total_count: 1,
          installations: [
            {
              id: 42,
              permissions: { actions: "read" },
              account: { login: "acme" },
            },
          ],
        });
      } else if (pathname === "/user/installations/42/repositories") {
        response = Response.json({
          total_count: 1,
          repositories: [{ ...repo, private: true, default_branch: "main" }],
        });
      } else if (pathname.startsWith("/repos/acme/pipeline/actions/runs/101")) {
        const match = /\/attempts\/(\d+)$/.exec(pathname);
        response = Response.json({
          id: 101,
          workflow_id: 11,
          run_attempt: match ? Number(match[1]) : 2,
          head_sha: sha,
          repository: { id: repo.id },
        });
      } else {
        assert.fail(`Unrecognized GitHub request: ${pathname}`);
      }
      Object.defineProperty(response, "url", { value: url });
      return response;
    },
    callbackTransport: async (url, headers, body) => {
      assert.equal(url.href, callback);
      const decoded = new Webhook(webhookSecret).verify(
        body,
        headers,
      ) as Record<string, unknown>;
      if (decoded.type === "verification") {
        verificationCount += 1;
        return {
          status: 200,
          body: JSON.stringify({ challenge: decoded.challenge }),
        };
      }
      successful.push(decoded);
      resolveEvent();
      return { status: 200, body: "" };
    },
  });
  context.after(() => events.close());

  const mcp = new McpServer({ name: "events-mcp-test", version: "1.0.0" });
  events.register(mcp);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const serverSend = serverTransport.send.bind(serverTransport);
  serverTransport.send = (payload, options) => {
    if (
      "result" in payload &&
      payload.result &&
      "capabilities" in payload.result
    ) {
      incomingCapability = payload.result.capabilities;
    }
    return serverSend(payload, options);
  };
  const send = clientTransport.send.bind(clientTransport);
  let authed = false;
  clientTransport.send = (payload, options) =>
    send(payload, {
      ...options,
      authInfo: authed
        ? { token: "app-token", clientId: "test-mcp", scopes: ["ci:read"] }
        : undefined,
    });
  const client = new Client({ name: "events-test-client", version: "1.0.0" });
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(() => client.close());
  assert.deepEqual((incomingCapability as { events?: unknown }).events, {});

  const catalog = await client.request(
    { method: "events/list" },
    z.object({
      events: z.array(
        z.object({ name: z.string(), delivery: z.array(z.string()) }),
      ),
    }),
  );
  assert.ok(
    catalog.events.some(
      (event) =>
        event.name === "ci.run.completed" && event.delivery.includes("webhook"),
    ),
  );

  const filters = {
    owner: "Acme",
    repo: "pipeline",
    workflowId: 11,
    runId: 101,
  };
  const parameters = {
    name: "ci.run.completed",
    arguments: filters,
    delivery: { mode: "webhook", url: callback, secret: webhookSecret },
    cursor: null,
  };
  const subscriptionOutput = z.object({
    id: z.string(),
    cursor: z.null(),
    truncated: z.literal(false),
  });
  await assert.rejects(
    client.request(
      { method: "events/subscribe", params: parameters },
      subscriptionOutput,
    ),
    /-32024/,
  );
  authed = true;

  const subscribe = (params: unknown) =>
    client.request({ method: "events/subscribe", params }, subscriptionOutput);
  const subscription = await subscribe(parameters);
  const refresh = await subscribe({
    ...parameters,
    arguments: { ...filters, owner: "acme" },
  });
  assert.deepEqual(subscription, refresh);
  assert.equal(verificationCount, 1);
  await assert.rejects(
    subscribe({
      ...parameters,
      delivery: { ...parameters.delivery, url: "https://localhost/internal" },
    }),
    /-32015/,
  );

  const server = createServer((req, res) => {
    void events
      .handleGitHubWebhook(req, res)
      .catch(() => res.writeHead(500).end());
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  context.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");

  async function emitRun(attempt: number) {
    const body = JSON.stringify({
      action: "completed",
      installation: { id: 42 },
      repository: repo,
      workflow_run: {
        id: 101,
        run_attempt: attempt,
        workflow_id: 11,
        status: "completed",
        conclusion: "failure",
        head_sha: sha,
        updated_at: now.toISOString(),
      },
    });
    const response = await fetch(
      `http://127.0.0.1:${address.port}/webhooks/github`,
      {
        method: "POST",
        body,
        headers: {
          "X-GitHub-Event": "workflow_run",
          "X-GitHub-Delivery": `12345678-1234-1234-1234-123456789ab${attempt}`,
          "X-Hub-Signature-256": await sign(secret, body),
          "Content-Type": "application/json",
        },
      },
    );
    return response.status;
  }

  function timeout() {
    return new Promise<never>((_, reject) => {
      setTimeout(
        () => reject(new Error("Expected event processing did not occur.")),
        3_000,
      ).unref();
    });
  }

  assert.equal(await emitRun(2), 202);
  await Promise.race([delivered, timeout()]);
  assert.equal(await emitRun(2), 200);
  assert.equal(successful.length, 1);
  const result = await client.callTool({
    name: "get_event_receipt",
    arguments: {
      owner: "acme",
      repo: "pipeline",
      eventId: receipt.event.eventId,
    },
  });
  assert.equal(result.isError, undefined);
  assert.match(JSON.stringify(result.structuredContent), /"accepted":true/);

  grantAllowed = false;
  assert.equal(await emitRun(3), 202);
  await Promise.race([revalidatedRevokedGrant, timeout()]);
  assert.equal(successful.length, 1);
  assert.deepEqual(
    await client.request(
      {
        method: "events/unsubscribe",
        params: {
          name: parameters.name,
          arguments: filters,
          delivery: { mode: "webhook", url: callback },
        },
      },
      z.object({}),
    ),
    {},
  );
  grantAllowed = true;
  const checksAtUnsubscribe = deliveryGrantChecks;
  assert.equal(await emitRun(4), 202);
  await events.close();
  assert.equal(deliveryGrantChecks, checksAtUnsubscribe);
  assert.equal(successful.length, 1);
});

test("callback transport accepts only approved HTTPS origins and rejects non-public addresses", async () => {
  const { isPublicAddress, parseCallbackUrl } =
    await import("../src/events/callback.ts");
  const allowlist = new Set(["chatgpt.com"]);
  assert.equal(
    parseCallbackUrl("https://chatgpt.com/events/123", allowlist).hostname,
    "chatgpt.com",
  );
  for (const url of [
    "http://chatgpt.com/",
    "https://chatgpt.com.attacker.example/",
    "https://chatgpt.com:8443/",
    "https://secret@chatgpt.com/",
    "https://chatgpt.com/#secret",
  ]) {
    assert.throws(() => parseCallbackUrl(url, allowlist));
  }
  for (const address of [
    "127.0.0.1",
    "169.254.169.254",
    "192.168.0.1",
    "::1",
    "::ffff:10.0.0.1",
    "fd00::1",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress("8.8.8.8"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
});
