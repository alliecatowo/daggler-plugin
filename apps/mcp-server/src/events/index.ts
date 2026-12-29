import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { githubId, repositoryInput } from "@daggler/ci-contracts";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ErrorCode,
  McpError,
  type ServerCapabilities,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { wwwAuthenticateHeader } from "../auth/challenges.ts";
import { DAGGLER_CI_READ_SCOPE } from "../auth/provider.ts";
import {
  GitHubActions,
  GitHubRunFilterMismatch,
  githubErrorMessage,
  githubEventAccessRevoked,
} from "../github/client.ts";
import {
  ciEventDataSchema,
  ciEventNames,
  ciEventSchema,
  createGitHubWebhookHandler,
  type CiEvent,
} from "../github/webhooks.ts";
import {
  type CallbackTransport,
  parseCallbackUrl,
  postCallback,
  signedHeaders,
} from "./callback.ts";
import { EventStore, type Subscription, type EventFilters } from "./store.ts";

interface GitHubIdentity {
  userId: number;
  accessToken: string;
}

interface EventOptions {
  databasePath: string;
  encryptionKey: Buffer;
  githubSecret: string;
  githubSubscriptionGrant(
    authInfo: AuthInfo | undefined,
  ): Promise<{ id: string; identity: GitHubIdentity } | undefined>;
  githubIdentityForGrant(grantId: string): Promise<GitHubIdentity | undefined>;
  revokeGitHubUser(userId: number): void | Promise<void>;
  callbackHosts?: string[];
  resourceMetadataUrl?: URL;
  callbackTransport?: CallbackTransport;
  githubFetch?: typeof fetch;
  now?: () => number;
}

const DAY_MS = 86_400_000;
const OLD_KEY_MS = 5 * 60 * 1_000;
const CALLBACK_VERIFIED_MS = 15 * 60 * 1_000;
const CALLBACK_ERROR = -32015;
const AUTHENTICATION_REQUIRED = -32024;
const MAX_EVENTS_PER_DRAIN = 20;

const jobArguments = repositoryInput.strict().extend({
  runId: githubId.optional(),
  attempt: githubId.optional(),
});
const runArguments = jobArguments.extend({ workflowId: githubId.optional() });
const completionArguments = runArguments.extend({
  pullRequestNumber: githubId
    .optional()
    .describe("The pull request number in the watched repository."),
  conclusion: z
    .enum([
      "success",
      "failure",
      "cancelled",
      "timed_out",
      "action_required",
      "neutral",
      "skipped",
      "stale",
      "startup_failure",
    ])
    .optional(),
});
const eventArguments = {
  "ci.run.started": runArguments,
  "ci.run.completed": completionArguments,
  "ci.job.completed": jobArguments,
};
const callbackUrl = z.string().max(2_048).min(1);
const callbackSecret = z
  .string()
  .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
  .max(94)
  .refine((secret) => {
    const raw = secret.slice("whsec_".length).replace(/=+$/, "");
    const decoded = Buffer.from(raw, "base64");
    return (
      decoded.byteLength >= 24 &&
      decoded.byteLength <= 64 &&
      decoded.toString("base64").replace(/=+$/, "") === raw
    );
  });

const delivery = z.object({ mode: z.literal("webhook"), url: callbackUrl });
const names = z.enum(ciEventNames);
const listRequest = z.object({
  method: z.literal("events/list"),
  params: z.object({}).optional(),
});
const subscribeRequest = z.object({
  method: z.literal("events/subscribe"),
  params: z.object({
    name: names,
    arguments: completionArguments,
    delivery: delivery.extend({ secret: callbackSecret }),
    cursor: z.null().optional(),
    ttlMs: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable()
      .optional(),
  }),
});
const unsubscribeRequest = z.object({
  method: z.literal("events/unsubscribe"),
  params: z.object({
    name: names,
    arguments: completionArguments,
    delivery,
  }),
});

const descriptions: Record<CiEvent["name"], string> = {
  "ci.run.started": "A GitHub Actions run attempt started.",
  "ci.run.completed":
    "A GitHub Actions run attempt finished, including its actual conclusion.",
  "ci.job.completed": "A GitHub Actions job finished within a run attempt.",
};

function normalizeFilters(
  name: CiEvent["name"],
  parameters: z.infer<typeof completionArguments>,
): EventFilters {
  const {
    owner,
    repo,
    runId,
    attempt,
    workflowId,
    pullRequestNumber,
    conclusion,
  } = parameters;
  if (attempt !== undefined && runId === undefined) {
    throw new McpError(
      ErrorCode.InvalidParams,
      "An attempt filter requires a run ID.",
    );
  }
  if (name === "ci.job.completed" && workflowId !== undefined) {
    throw new McpError(
      ErrorCode.InvalidParams,
      "This job event supports repo, run and attempt filters.",
    );
  }
  if (
    name !== "ci.run.completed" &&
    (pullRequestNumber !== undefined || conclusion !== undefined)
  ) {
    throw new McpError(
      ErrorCode.InvalidParams,
      "Pull request and conclusion filters require a completed workflow run event.",
    );
  }
  return {
    owner: owner.toLowerCase(),
    repo: repo.toLowerCase(),
    runId,
    attempt,
    workflowId,
    pullRequestNumber,
    conclusion,
  };
}

function subscriptionId(
  userId: number,
  name: string,
  url: URL,
  args: EventFilters,
): string {
  const keys = [
    userId,
    url.href,
    name,
    args.owner,
    args.repo,
    args.workflowId,
    args.runId,
    args.attempt,
  ];
  if (args.pullRequestNumber !== undefined || args.conclusion !== undefined) {
    keys.push(args.pullRequestNumber, args.conclusion);
  }
  const key = JSON.stringify(keys);
  return `sub_${createHash("sha256").update(key).digest("base64url")}`;
}

function byteEqual(expected: string, actual: unknown): boolean {
  if (typeof actual !== "string") return false;
  const first = Buffer.from(expected);
  const second = Buffer.from(actual);
  return (
    first.byteLength === second.byteLength && timingSafeEqual(first, second)
  );
}

function callbackError(
  reason: "invalid_url" | "challenge_failed" | "timeout",
): McpError {
  return new McpError(
    CALLBACK_ERROR,
    "The ChatGPT callback could not be verified.",
    { reason },
  );
}

export function createCiEvents(options: EventOptions) {
  const store = new EventStore(options.databasePath, options.encryptionKey);
  const now = options.now ?? Date.now;
  const allowedHosts = new Set(
    (options.callbackHosts ?? ["connectors.api.openai.com", "chatgpt.com"]).map(
      (host) => host.toLowerCase(),
    ),
  );
  const callbackTransport = options.callbackTransport ?? postCallback;
  const successfulVerifications = new Map<string, number>();
  let lastPrune = 0;
  let closing = false;
  let drain: Promise<void> | undefined;

  function checkedCallback(raw: string): URL {
    try {
      return parseCallbackUrl(raw, allowedHosts);
    } catch {
      const host = URL.parse(raw)?.hostname;
      console.info("Daggler rejected MCP event callback", {
        reason: "invalid_url",
        hostname: host && /^[a-z0-9.-]{1,253}$/i.test(host) ? host : undefined,
      });
      throw callbackError("invalid_url");
    }
  }

  async function post(
    record: Pick<Subscription, "id" | "secret" | "oldKey">,
    url: URL,
    eventId: string,
    body: string,
    readBody = true,
  ) {
    const signedAt = now();
    return callbackTransport(
      url,
      signedHeaders({
        id: record.id,
        eventId,
        secret: record.secret,
        oldSecret:
          record.oldKey && record.oldKey.expires > signedAt
            ? record.oldKey.secret
            : undefined,
        body,
        now: signedAt,
      }),
      body,
      { readBody },
    );
  }

  async function verifyCallback(
    userId: number,
    url: URL,
    id: string,
    secret: string,
  ) {
    const cacheKey = JSON.stringify([
      userId,
      id,
      url.href,
      createHash("sha256").update(secret).digest("hex"),
    ]);
    const expires = successfulVerifications.get(cacheKey);
    if (expires !== undefined && expires > now()) {
      successfulVerifications.delete(cacheKey);
      successfulVerifications.set(cacheKey, expires);
      return;
    }
    const challenge = randomUUID();
    const body = JSON.stringify({ type: "verification", challenge });
    let response: { status: number; body: string };
    try {
      response = await post(
        { id, secret },
        url,
        `msg_verification_${randomUUID()}`,
        body,
        true,
      );
    } catch (error) {
      throw callbackError(
        error instanceof Error &&
          ["AbortError", "TimeoutError"].includes(error.name)
          ? "timeout"
          : "challenge_failed",
      );
    }

    if (response.status < 200 || response.status >= 300)
      throw callbackError("challenge_failed");
    try {
      if (!byteEqual(challenge, JSON.parse(response.body).challenge))
        throw new Error("challenge mismatch");
    } catch {
      throw callbackError("challenge_failed");
    }

    successfulVerifications.delete(cacheKey);
    if (successfulVerifications.size >= 1_000) {
      const oldest = successfulVerifications.keys().next().value;
      if (oldest) successfulVerifications.delete(oldest);
    }
    successfulVerifications.set(cacheKey, now() + CALLBACK_VERIFIED_MS);
  }

  function github(token: string) {
    return new GitHubActions(token, { fetch: options.githubFetch });
  }

  async function authorize(authInfo: AuthInfo | undefined) {
    const grant = await options.githubSubscriptionGrant(authInfo);
    if (!grant) {
      console.info("Daggler MCP event authorization", {
        outcome: "missing_github_grant",
      });
      throw new McpError(
        AUTHENTICATION_REQUIRED,
        "Connect your GitHub account to subscribe to Actions events.",
      );
    }
    return grant;
  }

  async function subscribe(
    params: z.infer<typeof subscribeRequest>["params"],
    authInfo: AuthInfo | undefined,
  ) {
    const { name, delivery, ttlMs } = params;
    const args = normalizeFilters(name, params.arguments);
    const grant = await authorize(authInfo);
    const url = checkedCallback(delivery.url);
    const id = subscriptionId(grant.identity.userId, name, url, args);
    if (!store.canCreateSubscription(id, grant.identity.userId, now())) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "You have reached the active GitHub Actions event subscription limit.",
      );
    }
    let scope: { repositoryId: number };
    try {
      const { owner, repo, workflowId, runId, attempt } = args;
      scope = await github(grant.identity.accessToken).resolveEventScope({
        owner,
        repo,
        workflowId,
        runId,
        attempt,
      });
    } catch (error) {
      throw new McpError(ErrorCode.InvalidParams, githubErrorMessage(error));
    }
    await verifyCallback(grant.identity.userId, url, id, delivery.secret);

    const current = now();
    const expires = current + Math.min(DAY_MS, ttlMs ?? DAY_MS);
    const previous = store.subscription(id);
    const oldKey =
      previous?.expires &&
      previous.expires > current &&
      previous.secret !== delivery.secret
        ? { secret: previous.secret, expires: current + OLD_KEY_MS }
        : previous?.oldKey && previous.oldKey.expires > current
          ? previous.oldKey
          : undefined;

    if (
      !store.setSubscription(
        {
          id,
          userId: grant.identity.userId,
          grantId: grant.id,
          event: name,
          args,
          url: url.href,
          secret: delivery.secret,
          oldKey,
          repositoryId: scope.repositoryId,
          expires,
        },
        current,
      )
    ) {
      throw new McpError(
        ErrorCode.InvalidParams,
        "You have reached the active GitHub Actions event subscription limit.",
      );
    }

    return {
      id,
      refreshBefore: new Date(expires).toISOString(),
      cursor: null,
      truncated: false,
    };
  }

  async function unsubscribe(
    params: z.infer<typeof unsubscribeRequest>["params"],
    authInfo: AuthInfo | undefined,
  ) {
    const { identity } = await authorize(authInfo);
    const args = normalizeFilters(params.name, params.arguments);
    const url = checkedCallback(params.delivery.url);
    store.deleteSubscription(
      subscriptionId(identity.userId, params.name, url, args),
    );
    return {};
  }

  async function sendEvent(
    event: CiEvent,
    subscription: Subscription,
    attempt: number,
  ) {
    if (event.data.repositoryId !== subscription.repositoryId) {
      store.settle(event.eventId, subscription.id);
      return;
    }
    let identity: GitHubIdentity | undefined;
    try {
      identity = await options.githubIdentityForGrant(subscription.grantId);
      if (!identity || identity.userId !== subscription.userId) {
        store.deleteSubscription(subscription.id);
        return;
      }

      const data = event.data;
      const { workflowId, pullRequestNumber, conclusion } = subscription.args;
      const scope = await github(identity.accessToken).resolveEventScope({
        owner: data.repository.owner,
        repo: data.repository.name,
        runId: data.runId,
        attempt: data.attempt,
        workflowId,
        pullRequestNumber,
        conclusion,
        headSha: data.headSha,
      });
      if (scope.repositoryId !== subscription.repositoryId) {
        store.deleteSubscription(subscription.id);
        return;
      }
    } catch (error) {
      if (error instanceof GitHubRunFilterMismatch) {
        store.settle(event.eventId, subscription.id);
      } else if (githubEventAccessRevoked(error)) {
        store.deleteSubscription(subscription.id);
      } else {
        store.reschedule(event.eventId, subscription.id, attempt, now());
      }
      return;
    }

    const latest = store.subscription(subscription.id);
    if (
      !latest ||
      latest.expires <= now() ||
      latest.grantId !== subscription.grantId ||
      !store.hasDelivery(event.eventId, subscription.id)
    ) {
      return;
    }

    let callbackUrl: URL;
    try {
      callbackUrl = checkedCallback(latest.url);
    } catch {
      store.settle(event.eventId, subscription.id);
      return;
    }

    try {
      const { pullRequestNumber } = latest.args;
      const body = JSON.stringify(
        pullRequestNumber === undefined
          ? event
          : {
              ...event,
              data: { ...event.data, pullRequestNumbers: [pullRequestNumber] },
            },
      );
      const response = await post(
        latest,
        callbackUrl,
        event.eventId,
        body,
        false,
      );
      store.recordCallbackStatus(
        event.eventId,
        latest,
        response.status,
        now(),
        attempt,
      );
      if (response.status === 410) {
        store.deleteSubscription(subscription.id);
      } else if (
        (response.status >= 200 && response.status < 300) ||
        (response.status >= 300 &&
          response.status < 500 &&
          ![408, 425, 429].includes(response.status))
      ) {
        store.settle(event.eventId, subscription.id);
      } else {
        store.reschedule(event.eventId, subscription.id, attempt, now());
      }
    } catch {
      // Keep queued for a bounded retry with exponential backoff.
      store.reschedule(event.eventId, subscription.id, attempt, now());
    }
  }

  function drainQueue() {
    if (closing || drain) return drain;
    drain = (async () => {
      const current = now();
      if (current - lastPrune >= 60_000) {
        store.prune(current);
        lastPrune = current;
      }
      for (let count = 0; count < MAX_EVENTS_PER_DRAIN && !closing; count++) {
        const delivery = store.claim(now());
        if (!delivery) return;
        try {
          const subscription = store.subscription(delivery.subscriptionId);
          if (subscription)
            await sendEvent(delivery.event, subscription, delivery.attempt);
        } catch {
          store.reschedule(
            delivery.event.eventId,
            delivery.subscriptionId,
            delivery.attempt,
            now(),
          );
          console.error("Daggler CI event delivery failed.");
        }
      }
    })()
      .catch(() => {
        console.error("Daggler CI event queue could not be processed.");
      })
      .finally(() => {
        drain = undefined;
      });
    return drain;
  }

  const handleGitHubWebhook = createGitHubWebhookHandler({
    secret: options.githubSecret,
    async onReceipt(receipt) {
      const recorded = store.record(receipt, now());
      if (recorded) void drainQueue();
      return recorded;
    },
    onRevoked: options.revokeGitHubUser,
    now: () => new Date(now()),
  });

  const interval = setInterval(() => void drainQueue(), 2_000);
  interval.unref();
  void drainQueue();

  function registerReceiptTool(mcp: McpServer, metadataUrl: URL) {
    mcp.registerTool(
      "get_event_receipt",
      {
        title: "Get a GitHub Actions event receipt",
        description:
          "Verify Daggler received a GitHub Actions webhook and see the HTTP acknowledgement for your ChatGPT subscription. This is transport evidence only.",
        inputSchema: repositoryInput.extend({
          eventId: z.string().regex(/^evt_gh_[A-Za-z0-9_]{1,120}$/),
        }),
        outputSchema: z.object({
          event: ciEventSchema,
          githubDeliveryId: z.string(),
          receivedAt: z.iso.datetime(),
          callbacks: z.array(
            z.object({
              accepted: z.boolean(),
              status: z.number().int(),
              observedAt: z.iso.datetime(),
              attempts: githubId,
            }),
          ),
        }),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
        _meta: { securitySchemes: [{ type: "oauth2", scopes: ["ci:read"] }] },
      },
      async ({ eventId, ...filters }, { authInfo }) => {
        const grant = await options.githubSubscriptionGrant(authInfo);
        if (!grant) {
          const text = "Connect your GitHub account to read Actions receipts.";
          return {
            content: [{ type: "text", text }],
            isError: true,
            _meta: {
              "mcp/www_authenticate": [
                wwwAuthenticateHeader({
                  resourceMetadataUrl: metadataUrl.href,
                  scope: DAGGLER_CI_READ_SCOPE,
                  error: authInfo ? "insufficient_scope" : "invalid_token",
                  description: text,
                }),
              ],
            },
          };
        }
        try {
          const { repositoryId } = await github(
            grant.identity.accessToken,
          ).resolveEventScope(filters);
          const receipt = store.getReceipt(
            eventId,
            repositoryId,
            grant.identity.userId,
          );
          if (receipt) {
            return {
              content: [
                {
                  type: "text",
                  text: receipt.callbacks.some(({ accepted }) => accepted)
                    ? "GitHub webhook recorded and the ChatGPT callback acknowledged delivery."
                    : "GitHub webhook recorded. No acknowledged callback was recorded for your connection.",
                },
              ],
              structuredContent: receipt,
            };
          }
          return {
            content: [
              {
                type: "text",
                text: "No matching authorized GitHub webhook receipt was found.",
              },
            ],
            isError: true,
          };
        } catch (error) {
          return {
            content: [{ type: "text", text: githubErrorMessage(error) }],
            isError: true,
          };
        }
      },
    );
  }

  return {
    handleGitHubWebhook,
    deleteSubscriptionsForGrant(grantId: string) {
      store.deleteSubscriptionsForGrant(grantId);
    },
    deleteSubscriptionsForUser(userId: number) {
      store.deleteSubscriptionsForUser(userId);
    },
    register(mcp: McpServer) {
      if (options.resourceMetadataUrl)
        registerReceiptTool(mcp, options.resourceMetadataUrl);
      const capabilities: ServerCapabilities & { events: object } = {
        events: {},
      };
      mcp.server.registerCapabilities(capabilities);
      mcp.server.setRequestHandler(listRequest, () => ({
        events: ciEventNames.map((name) => ({
          name,
          description: descriptions[name],
          delivery: ["webhook"],
          inputSchema: z.toJSONSchema(eventArguments[name]),
          payloadSchema: z.toJSONSchema(ciEventDataSchema),
        })),
      }));
      mcp.server.setRequestHandler(
        subscribeRequest,
        ({ params }, { authInfo }) => subscribe(params, authInfo),
      );
      mcp.server.setRequestHandler(
        unsubscribeRequest,
        ({ params }, { authInfo }) => unsubscribe(params, authInfo),
      );
    },
    async close() {
      if (closing) return;
      closing = true;
      clearInterval(interval);
      await drain;
      store.close();
    },
  };
}
