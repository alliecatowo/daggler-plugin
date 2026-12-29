import type { IncomingMessage, ServerResponse } from "node:http";
import { githubId, repositorySchema } from "@daggler/ci-contracts";
import { verify } from "@octokit/webhooks-methods";
import { z } from "zod";
import { associatedPullRequestNumbers } from "./pull-request-associations.ts";

export const GITHUB_WEBHOOK_PATH = "/webhooks/github";
const MAX_REQUEST_BYTES = 1024 * 1024;

const githubDate = z.iso.datetime({ offset: true });
const githubSha = z.string().regex(/^[A-Fa-f0-9]{40}$/);
const githubStatus = z.string().max(40);
const githubConclusion = z.string().max(40).nullable();
const webhookRepository = z.object({
  id: githubId,
  name: repositorySchema.shape.name,
  owner: z.object({ login: repositorySchema.shape.owner }),
});

const deliverySchema = z.object({
  action: z.string(),
  installation: z.object({ id: githubId }),
  repository: webhookRepository,
});

const workflowRun = deliverySchema.extend({
  action: z.enum(["in_progress", "completed"]),
  workflow_run: z.object({
    id: githubId,
    run_attempt: githubId,
    workflow_id: githubId,
    status: githubStatus,
    conclusion: githubConclusion,
    head_sha: githubSha,
    run_started_at: githubDate.nullable().optional(),
    updated_at: githubDate,
    pull_requests: z.unknown().optional(),
  }),
});

const workflowJob = deliverySchema.extend({
  action: z.literal("completed"),
  workflow_job: z.object({
    id: githubId,
    run_id: githubId,
    run_attempt: githubId,
    status: githubStatus,
    conclusion: githubConclusion,
    head_sha: githubSha,
    completed_at: githubDate,
  }),
});

const revokedGitHubAuthorization = z.object({
  action: z.literal("revoked"),
  sender: z.object({ id: githubId }),
});

export const ciEventNames = [
  "ci.run.started",
  "ci.run.completed",
  "ci.job.completed",
] as const;

export const ciEventDataSchema = z.object({
  repository: repositorySchema,
  repositoryId: githubId,
  workflowId: githubId.nullable(),
  runId: githubId,
  attempt: githubId,
  jobId: githubId.nullable(),
  status: githubStatus,
  conclusion: githubConclusion,
  headSha: githubSha,
  pullRequestNumbers: z.array(githubId).optional(),
});

export const ciEventSchema = z.object({
  eventId: z.string(),
  name: z.enum(ciEventNames),
  timestamp: githubDate,
  data: ciEventDataSchema,
  cursor: z.null(),
});

export type CiEvent = z.infer<typeof ciEventSchema>;
export type GitHubReceipt = {
  deliveryId: string;
  installationId: number;
  receivedAt: string;
  event: CiEvent;
};

interface GitHubWebhookOptions {
  secret: string;
  onReceipt(receipt: GitHubReceipt): boolean | Promise<boolean>;
  onRevoked?(githubUserId: number): void | Promise<void>;
  now?: () => Date;
}

function normalizeWebhook(
  event: string,
  deliveryId: string,
  source: unknown,
  receivedAt: Date,
): GitHubReceipt | undefined {
  function build(
    payload: z.infer<typeof deliverySchema>,
    name: CiEvent["name"],
    occurredAt: string,
    details: Pick<
      CiEvent["data"],
      | "runId"
      | "attempt"
      | "workflowId"
      | "jobId"
      | "status"
      | "conclusion"
      | "headSha"
      | "pullRequestNumbers"
    >,
  ): GitHubReceipt {
    const { repository, installation } = payload;
    return {
      deliveryId,
      installationId: installation.id,
      receivedAt: receivedAt.toISOString(),
      event: {
        eventId: `evt_gh_${repository.id}_${details.runId}_${details.attempt}_${details.jobId ?? payload.action}`,
        name,
        timestamp: occurredAt,
        data: {
          ...details,
          repository: { owner: repository.owner.login, name: repository.name },
          repositoryId: repository.id,
        },
        cursor: null,
      },
    };
  }

  if (
    event === "workflow_run" &&
    (isAction(source, "in_progress") || isAction(source, "completed"))
  ) {
    const payload = workflowRun.parse(source);
    const run = payload.workflow_run;
    const started = payload.action === "in_progress";
    const pullRequestNumbers = associatedPullRequestNumbers(
      run.pull_requests,
      payload.repository.id,
    );
    return build(
      payload,
      started ? "ci.run.started" : "ci.run.completed",
      started ? (run.run_started_at ?? run.updated_at) : run.updated_at,
      {
        workflowId: run.workflow_id,
        runId: run.id,
        attempt: run.run_attempt,
        jobId: null,
        status: run.status,
        conclusion: run.conclusion,
        headSha: run.head_sha,
        ...(pullRequestNumbers.length ? { pullRequestNumbers } : {}),
      },
    );
  }

  if (event === "workflow_job" && isAction(source, "completed")) {
    const payload = workflowJob.parse(source);
    const job = payload.workflow_job;
    return build(payload, "ci.job.completed", job.completed_at, {
      workflowId: null,
      runId: job.run_id,
      attempt: job.run_attempt,
      jobId: job.id,
      status: job.status,
      conclusion: job.conclusion,
      headSha: job.head_sha,
    });
  }

  return undefined;
}

function isAction(value: unknown, action: string): boolean {
  return Boolean(
    value &&
    typeof value === "object" &&
    "action" in value &&
    value.action === action,
  );
}

function respond(response: ServerResponse, status: number, body?: object) {
  response.writeHead(
    status,
    body ? { "content-type": "application/json" } : undefined,
  );
  response.end(body ? JSON.stringify(body) : undefined);
}

export function createGitHubWebhookHandler(options: GitHubWebhookOptions) {
  if (options.secret.length < 24)
    throw new Error(
      "GitHub webhook signing requires a secret of at least 24 characters.",
    );
  const now = options.now ?? (() => new Date());

  return async function handleGitHubWebhook(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if (request.method !== "POST") {
      response.setHeader("allow", "POST");
      return respond(response, 405);
    }

    const signature = request.headers["x-hub-signature-256"];
    const event = request.headers["x-github-event"];
    const delivery = request.headers["x-github-delivery"];
    if (
      typeof signature !== "string" ||
      !/^sha256=[A-Fa-f0-9]{64}$/.test(signature) ||
      typeof event !== "string" ||
      !/^[a-z_]{1,45}$/.test(event) ||
      typeof delivery !== "string" ||
      !/^[A-Fa-f0-9-]{36}$/.test(delivery)
    ) {
      request.resume();
      return respond(response, 401);
    }
    if (
      !request.headers["content-type"]?.match(/^application\/json(?:\s*;|$)/i)
    ) {
      request.resume();
      return respond(response, 415);
    }

    let bytes = 0;
    const chunks: Buffer[] = [];
    const deadline = AbortSignal.timeout(10_000);
    const onAbort = () => request.destroy(new Error("Webhook body timeout."));
    deadline.addEventListener("abort", onAbort, { once: true });
    try {
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        const buffer = Buffer.from(chunk);
        bytes += buffer.byteLength;
        if (bytes > MAX_REQUEST_BYTES) {
          response.setHeader("connection", "close");
          request.resume();
          return respond(response, 413);
        }
        chunks.push(buffer);
      }
    } catch {
      if (!response.headersSent) {
        response.setHeader("connection", "close");
        return respond(response, deadline.aborted ? 408 : 400);
      }
      return;
    } finally {
      deadline.removeEventListener("abort", onAbort);
    }

    let payload: unknown;
    let receipt: GitHubReceipt | undefined;
    let revokedGitHubUser: number | undefined;
    try {
      const body = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(Buffer.concat(chunks));
      if (!(await verify(options.secret, body, signature)))
        return respond(response, 401);
      if (event === "ping") return respond(response, 204);
      payload = JSON.parse(body);
      receipt = normalizeWebhook(event, delivery, payload, now());
      if (
        event === "github_app_authorization" &&
        isAction(payload, "revoked")
      ) {
        revokedGitHubUser = revokedGitHubAuthorization.parse(payload).sender.id;
      }
    } catch {
      return respond(response, 400);
    }

    if (revokedGitHubUser !== undefined) {
      await options.onRevoked?.(revokedGitHubUser);
    }
    if (!receipt) return respond(response, 204);
    const accepted = await options.onReceipt(receipt);
    respond(response, accepted ? 202 : 200, {
      accepted,
      eventId: receipt.event.eventId,
    });
  };
}
