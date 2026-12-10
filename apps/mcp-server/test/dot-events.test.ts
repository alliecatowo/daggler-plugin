import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { sign } from "@octokit/webhooks-methods";
import { Webhook } from "standardwebhooks";
import { z } from "zod";
import { createCiEvents } from "../src/events/index.ts";
import { EventStore, type Subscription } from "../src/events/store.ts";
import type { CiEvent, GitHubReceipt } from "../src/github/webhooks.ts";

const repo = { id: 14, name: "pipeline", owner: { login: "acme" } };
const headSha = "0123456789abcdef0123456789abcdef01234567";
const eventSecret = "test-github-secret-for-signed-events";
const callbackSecret = `whsec_${Buffer.alloc(32, 9).toString("base64")}`;
const callbackUrl = "https://chatgpt.com/dot-events-test";
const callbackResult = z.object({ id: z.string() });
const fixedClock = new Date("2026-12-10T00:00:00Z");
const pr = (number: number, repositoryId = repo.id) => ({
  number,
  base: { repo: { id: repositoryId } },
});
const run = (
  id: number,
  attempt = 1,
  conclusion = "failure",
  pullRequests: unknown = [pr(42)],
) => ({
  id,
  run_attempt: attempt,
  workflow_id: 11,
  status: "completed",
  conclusion,
  head_sha: headSha,
  updated_at: fixedClock.toISOString(),
  pull_requests: pullRequests,
});

test("upgrades existing subscription storage and makes PR plus conclusion filters fail closed", () => {
  const directory = mkdtempSync(join(tmpdir(), "daggler-dot-ci-"));
  const database = join(directory, "events.sqlite");
  const key = Buffer.alloc(32, 4);
  const now = Number(fixedClock);
  const base: Subscription = {
    id: "legacy-sub",
    userId: 5,
    grantId: "grant",
    event: "ci.run.completed",
    repositoryId: repo.id,
    args: { owner: repo.owner.login, repo: repo.name },
    url: callbackUrl,
    secret: callbackSecret,
    expires: now + 10_000,
  };
  try {
    const original = new EventStore(database, key);
    assert.equal(original.setSubscription(base, now), true);
    original.close();

    const schema = new DatabaseSync(database);
    schema.exec(
      "ALTER TABLE ci_event_subscriptions DROP COLUMN pull_request_number; ALTER TABLE ci_event_subscriptions DROP COLUMN conclusion;",
    );
    schema.close();

    const updated = new EventStore(database, key);
    try {
      assert.deepEqual(updated.subscription(base.id), base);
      const filtered = {
        ...base,
        id: "filtered-sub",
        args: { ...base.args, pullRequestNumber: 42, conclusion: "failure" },
      };
      assert.equal(updated.setSubscription(filtered, now), true);
      updated.deleteSubscription(base.id);

      function record(
        eventId: string,
        conclusion: string,
        pullRequestNumbers?: number[],
        repositoryId = repo.id,
      ) {
        const receipt: GitHubReceipt = {
          deliveryId: `delivery-${eventId}`,
          installationId: 5,
          receivedAt: fixedClock.toISOString(),
          event: {
            eventId,
            name: "ci.run.completed",
            timestamp: fixedClock.toISOString(),
            cursor: null,
            data: {
              repository: { owner: repo.owner.login, name: repo.name },
              repositoryId,
              workflowId: 11,
              runId: 100,
              attempt: 1,
              jobId: null,
              status: "completed",
              conclusion,
              headSha,
              pullRequestNumbers,
            },
          },
        };
        return updated.record(receipt, now);
      }
      assert.equal(record("absent", "failure"), true);
      assert.equal(record("other-pr", "failure", [43]), true);
      assert.equal(record("other-repo", "failure", [42], 77), true);
      assert.equal(record("other-conclusion", "success", [42]), true);
      assert.equal(updated.claim(now), undefined);
      assert.equal(record("matched", "failure", [42, 43]), true);
      assert.equal(updated.claim(now)?.subscriptionId, filtered.id);
      assert.equal(updated.claim(now), undefined);
      assert.equal(record("matched", "failure", [42]), false);
    } finally {
      updated.close();
    }
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

test("a Dot-facing subscription sends an exact GitHub-confirmed PR run attempt once", async (t) => {
  let grantAvailable = true;
  const pullsSeen: Array<number | undefined> = [];
  const received: CiEvent[] = [];
  const providerRuns = new Map<string, ReturnType<typeof run>>();
  const eventService = createCiEvents({
    databasePath: ":memory:",
    encryptionKey: Buffer.alloc(32, 4),
    githubSecret: eventSecret,
    githubSubscriptionGrant: async (auth) =>
      auth?.token === "dot-token"
        ? {
            id: "dot-grant",
            identity: { userId: 5, accessToken: "github-test-user" },
          }
        : undefined,
    githubIdentityForGrant: async () =>
      grantAvailable
        ? { userId: 5, accessToken: "github-test-user" }
        : undefined,
    revokeGitHubUser: () => {},
    githubFetch: async (input) => {
      const url = new URL(String(input));
      let response: Response;
      if (url.pathname === "/user/installations") {
        response = Response.json({
          total_count: 1,
          installations: [
            {
              id: 5,
              account: { login: repo.owner.login },
              permissions: { actions: "read" },
            },
          ],
        });
      } else if (url.pathname === "/user/installations/5/repositories") {
        response = Response.json({ total_count: 1, repositories: [repo] });
      } else if (url.pathname === "/repos/acme/pipeline/actions/workflows/11") {
        response = Response.json({ id: 11 });
      } else {
        const match =
          /^\/repos\/acme\/pipeline\/actions\/runs\/(\d+)\/attempts\/(\d+)$/.exec(
            url.pathname,
          );
        assert.ok(match, `Unexpected provider call ${url.pathname}`);
        const value = providerRuns.get(`${match[1]}:${match[2]}`);
        pullsSeen.push(Number(match[1]));
        response = value
          ? Response.json(value)
          : Response.json({ message: "Not found" }, { status: 404 });
      }
      Object.defineProperty(response, "url", { value: url.href });
      return response;
    },
    callbackTransport: async (url, headers, body) => {
      assert.equal(url.href, callbackUrl);
      const decoded = new Webhook(callbackSecret).verify(body, headers) as {
        type?: string;
        challenge?: string;
      };
      if (decoded.type === "verification") {
        return {
          status: 200,
          body: JSON.stringify({ challenge: decoded.challenge }),
        };
      }
      received.push(decoded as CiEvent);
      return { status: 202, body: "" };
    },
  });
  t.after(() => eventService.close());

  const mcp = new McpServer({ name: "dot-ci-test", version: "1.0.0" });
  eventService.register(mcp);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const send = clientTransport.send.bind(clientTransport);
  clientTransport.send = (payload, options) =>
    send(payload, {
      ...options,
      authInfo: {
        token: "dot-token",
        clientId: "dot-client",
        scopes: ["ci:read"],
      },
    });
  const client = new Client({ name: "dot-test-host", version: "1.0.0" });
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(() => client.close());

  const catalog = await client.request(
    { method: "events/list" },
    z.object({
      events: z.array(
        z.object({
          name: z.string(),
          inputSchema: z.object({
            properties: z.record(z.string(), z.unknown()),
          }),
        }),
      ),
    }),
  );
  const completion = catalog.events.find(
    (event) => event.name === "ci.run.completed",
  );
  assert.ok(completion?.inputSchema.properties.pullRequestNumber);
  assert.ok(completion.inputSchema.properties.conclusion);
  assert.equal(
    catalog.events.find((event) => event.name === "ci.job.completed")
      ?.inputSchema.properties.pullRequestNumber,
    undefined,
  );

  const delivery = {
    mode: "webhook",
    url: callbackUrl,
    secret: callbackSecret,
  };
  const args = { owner: "Acme", repo: "pipeline", workflowId: 11 };
  const subscribe = (parameters: object) =>
    client.request(
      { method: "events/subscribe", params: parameters },
      callbackResult,
    );
  await assert.rejects(
    subscribe({
      name: "ci.job.completed",
      arguments: { ...args, workflowId: undefined, pullRequestNumber: 42 },
      delivery,
    }),
    /require a completed workflow run event/,
  );

  const unchanged = await subscribe({
    name: "ci.run.completed",
    arguments: args,
    delivery,
  });
  const oldId = createHash("sha256")
    .update(
      JSON.stringify([
        5,
        callbackUrl,
        "ci.run.completed",
        "acme",
        "pipeline",
        11,
        null,
        null,
      ]),
    )
    .digest("base64url");
  assert.equal(unchanged.id, `sub_${oldId}`);
  await client.request(
    {
      method: "events/unsubscribe",
      params: { name: "ci.run.completed", arguments: args, delivery },
    },
    z.object({}),
  );

  const filters = { ...args, pullRequestNumber: 42, conclusion: "failure" };
  const watch = await subscribe({
    name: "ci.run.completed",
    arguments: filters,
    delivery,
  });
  const replay = await subscribe({
    name: "ci.run.completed",
    arguments: { ...filters, owner: "acme" },
    delivery,
  });
  assert.deepEqual(watch, replay);
  assert.notEqual(watch.id, unchanged.id);

  const server = createServer((req, res) => {
    void eventService
      .handleGitHubWebhook(req, res)
      .catch(() => res.writeHead(500).end());
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");

  async function sendRun(payload: ReturnType<typeof run>, id: string) {
    const body = JSON.stringify({
      action: "completed",
      installation: { id: 5 },
      repository: repo,
      workflow_run: payload,
    });
    const response = await fetch(
      `http://127.0.0.1:${address.port}/webhooks/github`,
      {
        method: "POST",
        body,
        headers: {
          "X-GitHub-Event": "workflow_run",
          "X-GitHub-Delivery": `12345678-1234-1234-1234-123456789a${id}`,
          "X-Hub-Signature-256": await sign(eventSecret, body),
          "Content-Type": "application/json",
        },
      },
    );
    await response.text();
    return response.status;
  }

  const malformedLink = run(100, 1, "failure", [pr(42, 77), { number: 42 }]);
  assert.equal(await sendRun(malformedLink, "01"), 202);
  assert.equal(await sendRun(run(101, 1, "success"), "02"), 202);
  providerRuns.set("102:1", run(102, 1, "failure", []));
  assert.equal(await sendRun(run(102), "03"), 202);
  providerRuns.set("103:1", { ...run(103), head_sha: "a".repeat(40) });
  assert.equal(await sendRun(run(103), "04"), 202);
  providerRuns.set("104:2", run(104, 1));
  assert.equal(await sendRun(run(104, 2), "05"), 202);
  assert.equal(await sendRun(run(108), "09"), 202);
  providerRuns.set("105:1", run(105));
  providerRuns.set("105:2", run(105, 2));
  assert.equal(
    await sendRun(
      run(105, 1, "failure", [pr(42), pr(47), pr(42), pr(99, 77)]),
      "06",
    ),
    202,
  );
  assert.equal(await sendRun(run(105, 2), "07"), 202);
  assert.equal(await sendRun(run(105, 2), "07"), 200);

  for (let retries = 0; received.length < 2 && retries < 40; retries++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.deepEqual(pullsSeen, [102, 103, 104, 108, 105, 105]);
  assert.deepEqual(
    received.map(({ data }) => [
      data.runId,
      data.attempt,
      data.headSha,
      data.pullRequestNumbers,
    ]),
    [
      [105, 1, headSha, [42]],
      [105, 2, headSha, [42]],
    ],
  );
  grantAvailable = false;
  assert.equal(await sendRun(run(106), "08"), 202);
  await eventService.close();
  assert.equal(received.length, 2);
});
