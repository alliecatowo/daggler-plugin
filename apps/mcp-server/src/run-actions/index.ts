import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  GitHubActions,
  githubAuthenticationExpired,
  githubErrorMessage,
  githubRequestStatus,
} from "../github/client.ts";
import {
  prepareRunActionSchema,
  previewSchema,
  receiptSchema,
  repositoryInput,
  githubId,
  type BoundRunAction,
  type PrepareRunAction,
  type RunActionReceipt,
  type LiveRun,
  type SandboxControls,
  type PublishReceipt,
  type RepositoryWorkflowOrigin,
} from "@daggler/ci-contracts";
import { readFieldValues } from "@daggler/workflow";
import { canonicalInputs, type SandboxRunPolicy } from "./policy.ts";
import { RunActionStore } from "./store.ts";

export { parseSandboxRunAllowlist, type SandboxRunPolicy } from "./policy.ts";

const mcpScopes = ["ci:run"];
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const dispatchShape = prepareRunActionSchema.options[1].shape;
// MCP tool discovery requires an object at the root. The action union validates
// the action-specific fields before a preview can be saved.
const prepareToolInput = repositoryInput.strict().extend({
  action: z.enum(["rerun", "dispatch"]),
  runId: githubId.optional().describe("Required for a rerun."),
  attempt: githubId
    .optional()
    .describe("Required for a rerun. The current completed attempt number."),
  jobId: githubId
    .optional()
    .describe("When supplied, rerun this failed job and its dependent jobs."),
  workflowId: githubId.optional().describe("Required for a dispatch."),
  ref: dispatchShape.ref
    .optional()
    .describe("Required for a dispatch. The exact configured ref."),
  publicationApprovalId: dispatchShape.publicationApprovalId,
  sourcePath: dispatchShape.sourcePath,
  inputs: dispatchShape.inputs
    .unwrap()
    .optional()
    .describe("The explicitly approved values for the dispatch."),
});

interface Identity {
  userId: number;
  accessToken: string;
}

type ClientIdentity = Identity & { clientId: string };

interface RunActionServiceOptions {
  databasePath: string;
  allowlist: readonly SandboxRunPolicy[];
  fetch?: typeof fetch;
  now?: () => number;
  publicationReceipt?(
    approvalId: string,
    userId: number,
  ): PublishReceipt | undefined;
}

interface RunActionToolOptions {
  actions: SandboxRunActions;
  authorize(authInfo: AuthInfo | undefined): Promise<Identity | undefined>;
  resourceMetadataUrl: string;
  workflowResourceUri: string;
}

class RunActionError extends Error {}

function normalizedRepository(owner: string, repo: string) {
  return { owner: owner.toLowerCase(), repo: repo.toLowerCase() };
}

function compareRepo(
  policy: { owner: string; repo: string },
  input: { owner: string; repo: string },
) {
  return (
    policy.owner.toLowerCase() === input.owner.toLowerCase() &&
    policy.repo.toLowerCase() === input.repo.toLowerCase()
  );
}

function dispatchPermitted(
  policy: SandboxRunPolicy | undefined,
): SandboxRunPolicy {
  if (!policy?.dispatch)
    throw new RunActionError(
      "That exact repository, workflow and ref is not approved for sandbox dispatch.",
    );
  return policy;
}

function failureMessage(error: unknown) {
  if (error instanceof RunActionError) return error.message;
  return githubErrorMessage(error);
}

class SandboxRunActions {
  readonly #store: RunActionStore;
  readonly #allowlist: readonly SandboxRunPolicy[];
  readonly #fetch?: typeof fetch;
  readonly #now: () => number;
  readonly #publicationReceipt: RunActionServiceOptions["publicationReceipt"];

  constructor(options: RunActionServiceOptions) {
    this.#store = new RunActionStore(options.databasePath);
    this.#allowlist = structuredClone(options.allowlist);
    this.#fetch = options.fetch;
    this.#now = options.now ?? Date.now;
    this.#publicationReceipt = options.publicationReceipt;
  }

  #publicationPolicy(receipt: PublishReceipt) {
    if (receipt.status !== "published" || !receipt.dispatchEligible) return;
    const { target } = receipt;
    return this.#allowlist.find(
      (policy) =>
        compareRepo(policy, target) &&
        policy.repositoryId === target.repositoryId &&
        policy.ref === target.baseBranch &&
        policy.headSha === target.baseSha &&
        policy.dispatch?.published?.path === target.path,
    );
  }

  publishedDispatchControls(
    receipt: PublishReceipt,
  ): SandboxControls["dispatch"] {
    const policy = this.#publicationPolicy(receipt);
    if (policy?.dispatch && this.#publicationReceipt)
      return {
        workflowId: policy.workflowId,
        ref: receipt.target.branch,
        choices: policy.dispatch.inputs,
      };
  }

  async controlsForWorkflow(
    identity: Identity,
    origin: RepositoryWorkflowOrigin,
    source: string,
  ): Promise<SandboxControls["dispatch"]> {
    const ref = origin.ref.replace(/^refs\/(?:heads|tags)\//, "");
    if (ref.startsWith("daggler/publish/")) return;
    const policy = this.#allowlist.find(
      (candidate) =>
        compareRepo(candidate, origin) &&
        candidate.repositoryId === origin.expectedRepositoryId &&
        candidate.workflowId === origin.workflowId &&
        candidate.ref === ref &&
        candidate.headSha === origin.headSha &&
        candidate.dispatch,
    );
    if (!policy?.dispatch) return;
    const trigger = readFieldValues(source).on;
    const declaresDispatch =
      trigger === "workflow_dispatch" ||
      (Array.isArray(trigger) && trigger.includes("workflow_dispatch")) ||
      (trigger !== null &&
        typeof trigger === "object" &&
        Object.hasOwn(trigger, "workflow_dispatch"));
    if (!declaresDispatch) return;
    const github = new GitHubActions(identity.accessToken, {
      fetch: this.#fetch,
    });
    const live = await github.getSandboxDispatchState({
      ...origin,
      ref,
      sourcePath: origin.path,
    });
    if (
      live.repositoryId === policy.repositoryId &&
      live.workflowId === policy.workflowId &&
      live.headSha === policy.headSha
    )
      return {
        workflowId: policy.workflowId,
        ref,
        choices: policy.dispatch.inputs,
      };
  }

  // Reading a historical attempt never creates an approval. Offer controls only
  // for a live, push-authorized repository matching this installation's policy.
  async controlsForRun(
    identity: Identity,
    repository: { owner: string; repo: string },
    run: LiveRun,
  ): Promise<SandboxControls | undefined> {
    const candidates = this.#allowlist.filter(
      (policy) =>
        compareRepo(policy, repository) &&
        policy.ref === run.branch &&
        policy.headSha === run.headSha,
    );
    if (!candidates.length) return;
    const github = new GitHubActions(identity.accessToken, {
      fetch: this.#fetch,
    });
    const live = await github.getSandboxRerunState({
      ...repository,
      runId: run.id,
    });
    if (
      live.runId !== run.id ||
      live.attempt !== run.attempt ||
      live.sourceRepositoryId !== live.repositoryId
    )
      return;
    const policy = candidates.find(
      (candidate) =>
        candidate.workflowId === live.workflowId &&
        candidate.repositoryId === live.repositoryId &&
        candidate.ref === live.ref &&
        candidate.headSha === live.headSha,
    );
    if (!policy) return;
    const rerun = Boolean(policy.rerun && live.status === "completed");
    const dispatch = policy.dispatch
      ? {
          workflowId: policy.workflowId,
          ref: policy.ref,
          choices: policy.dispatch.inputs,
        }
      : undefined;
    if (rerun || dispatch) return { rerun, dispatch };
  }

  async #resolve(
    github: GitHubActions,
    input: PrepareRunAction,
    userId: number,
  ): Promise<BoundRunAction> {
    const repo = normalizedRepository(input.owner, input.repo);
    const allowed = this.#allowlist.filter((policy) =>
      compareRepo(policy, input),
    );
    if (!allowed.length)
      throw new RunActionError(
        "That repository is outside the configured sandbox.",
      );

    if (input.action === "rerun") {
      const candidates = allowed.filter((policy) => policy.rerun);
      if (!candidates.length)
        throw new RunActionError(
          "Reruns are not enabled for this sandbox repository.",
        );
      const run = await github.getSandboxRerunState({
        ...repo,
        runId: input.runId,
      });
      if (
        run.runId !== input.runId ||
        run.attempt !== input.attempt ||
        run.status !== "completed"
      ) {
        throw new RunActionError(
          "The selected attempt is no longer the latest completed attempt. Inspect the run again before requesting approval.",
        );
      }
      const policy = candidates.find(
        (candidate) =>
          candidate.repositoryId === run.repositoryId &&
          candidate.workflowId === run.workflowId &&
          candidate.ref === run.ref &&
          candidate.headSha === run.headSha,
      );
      if (!policy || run.sourceRepositoryId !== run.repositoryId) {
        throw new RunActionError(
          "The original run does not match the reviewed sandbox workflow, ref and commit.",
        );
      }
      if (input.jobId && run.runRepositoryId !== policy.repositoryId)
        throw new RunActionError(
          "GitHub did not verify the owning repository for this attempt.",
        );
      const job = input.jobId
        ? await github.verifySandboxRerunJob({
            ...repo,
            runId: input.runId,
            attempt: input.attempt,
            headSha: policy.headSha,
            jobId: input.jobId,
          })
        : undefined;
      return {
        ...repo,
        action: "rerun",
        repositoryId: policy.repositoryId,
        workflowId: policy.workflowId,
        ref: policy.ref,
        headSha: policy.headSha,
        runId: input.runId,
        attempt: input.attempt,
        ...(job && { job }),
      };
    }

    if (
      input.ref.startsWith("daggler/publish/") &&
      !input.publicationApprovalId
    )
      throw new RunActionError(
        "Review dispatch from the confirmed publication receipt for this branch.",
      );
    const publication = input.publicationApprovalId
      ? this.#publicationReceipt?.(input.publicationApprovalId, userId)
      : undefined;
    if (
      input.publicationApprovalId &&
      (!publication ||
        publication.approvalId !== input.publicationApprovalId ||
        !compareRepo(publication.target, input) ||
        publication.target.branch !== input.ref)
    )
      throw new RunActionError(
        "This branch has no matching confirmed publication for your connected GitHub account.",
      );
    const policy = dispatchPermitted(
      publication
        ? this.#publicationPolicy(publication)
        : allowed.find(
            (candidate) =>
              candidate.workflowId === input.workflowId &&
              candidate.ref === input.ref,
          ),
    );
    if (policy.workflowId !== input.workflowId)
      throw new RunActionError(
        "The selected workflow does not match the published sandbox policy.",
      );
    let inputs;
    try {
      inputs = canonicalInputs(policy, input.inputs);
    } catch (error) {
      throw new RunActionError(
        error instanceof Error
          ? error.message
          : "The dispatch inputs are not approved.",
      );
    }
    const live = await github.getSandboxDispatchState({
      ...repo,
      workflowId: input.workflowId,
      ref: input.ref,
      publishedPath: publication?.target.path,
      sourcePath: input.sourcePath,
    });
    const headSha = publication?.commitSha ?? policy.headSha;
    if (
      live.repositoryId !== policy.repositoryId ||
      live.workflowId !== policy.workflowId ||
      live.headSha !== headSha
    ) {
      throw new RunActionError(
        "The sandbox ref no longer points to the reviewed repository, workflow and commit.",
      );
    }
    return {
      ...repo,
      action: "dispatch",
      repositoryId: policy.repositoryId,
      workflowId: policy.workflowId,
      ref: input.ref,
      headSha,
      ...(publication && { publicationApprovalId: publication.approvalId }),
      ...(input.sourcePath && { sourcePath: input.sourcePath }),
      inputs,
    };
  }

  async prepare(identity: ClientIdentity, input: PrepareRunAction) {
    const github = new GitHubActions(identity.accessToken, {
      fetch: this.#fetch,
    });
    const target = await this.#resolve(github, input, identity.userId);
    return this.#store.create(
      identity.userId,
      identity.clientId,
      target,
      this.#now(),
    );
  }

  async confirm(
    identity: ClientIdentity,
    token: string,
  ): Promise<RunActionReceipt> {
    const approval = this.#store.consume(
      token,
      identity.userId,
      identity.clientId,
      this.#now(),
    );
    if (!approval)
      throw new RunActionError(
        "This sandbox approval expired, was already used, or belongs to a different GitHub connection.",
      );

    const github = new GitHubActions(identity.accessToken, {
      fetch: this.#fetch,
    });
    const { approvalId, target } = approval;
    const current = await this.#resolve(
      github,
      target.action === "rerun" && target.job
        ? { ...target, jobId: target.job.id }
        : target,
      identity.userId,
    );
    if (approval.expires <= this.#now()) {
      throw new RunActionError(
        "The approval expired during provider verification. Prepare a new approval.",
      );
    }
    // Compare semantic targets after parsing the stored schema. JSON object member order is irrelevant.
    if (
      current.repositoryId !== target.repositoryId ||
      current.workflowId !== target.workflowId ||
      current.ref !== target.ref ||
      current.headSha !== target.headSha ||
      (target.action === "rerun" &&
        (current.action !== "rerun" ||
          current.job?.id !== target.job?.id ||
          current.job?.name !== target.job?.name))
    ) {
      throw new RunActionError(
        "The sandbox target changed after review. Prepare a new approval.",
      );
    }
    if (
      target.action === "rerun" &&
      !this.#store.claimRerun(target, approvalId, this.#now())
    ) {
      throw new RunActionError(
        "Daggler already submitted an approval for this attempt. Inspect the current GitHub run.",
      );
    }

    let status: RunActionReceipt["status"] = "unknown";
    let message =
      "The provider result could not be verified. Inspect GitHub before preparing another action.";
    let githubStatus: number | null = null;
    let runId: number | null = target.action === "rerun" ? target.runId : null;
    let attempt: number | undefined;
    try {
      if (target.action === "rerun") {
        githubStatus = target.job
          ? await github.postSandboxJobRerun({
              ...target,
              jobId: target.job.id,
            })
          : await github.postSandboxRerun(target);
        if (githubStatus === 201) {
          status = "accepted";
          message = target.job
            ? "GitHub accepted the rerun request for the selected job and its dependent jobs at the original workflow commit."
            : "GitHub accepted the rerun request for the original workflow commit.";
        }
      } else {
        const response = await github.postSandboxDispatch(target);
        githubStatus = response.status;
        if (
          target.publicationApprovalId &&
          (githubStatus === 200 || githubStatus === 204)
        ) {
          message =
            "GitHub returned no verified run at the published commit. Check for a matching run in the publication receipt.";
          if (response.runId) {
            attempt = await github
              .verifyPublishedDispatchRun(target, response.runId)
              .catch(() => undefined);
            if (attempt) {
              runId = response.runId;
              status = "accepted";
              message =
                "GitHub verified the dispatched run and attempt at the published commit.";
            }
          }
        } else {
          runId = response.runId ?? null;
          if (
            (githubStatus === 200 && runId !== null) ||
            githubStatus === 204
          ) {
            status = "accepted";
            message = runId
              ? "GitHub accepted the sandbox dispatch and returned a run ID."
              : "GitHub accepted the sandbox dispatch and returned no run ID.";
          }
        }
      }
    } catch (error) {
      githubStatus = githubRequestStatus(error) ?? null;
      if (
        githubStatus !== null &&
        githubStatus >= 400 &&
        githubStatus < 500 &&
        ![408, 409, 425, 429].includes(githubStatus)
      ) {
        status = "rejected";
        message = githubErrorMessage(error);
        if (target.action === "rerun")
          this.#store.releaseRerun(target, approvalId);
      }
    }

    const repoUrl = `https://github.com/${target.owner}/${target.repo}/actions`;
    const receipt: RunActionReceipt = {
      kind: "github-run-action-receipt",
      evidence: "github-actions",
      approvalId,
      status,
      target,
      githubStatus,
      runId,
      ...(attempt && { attempt }),
      url: runId
        ? `${repoUrl}/runs/${runId}${attempt ? `/attempts/${attempt}` : ""}`
        : repoUrl,
      observedAt: new Date(this.#now()).toISOString(),
      message,
    };
    this.#store.saveReceipt(receipt);
    return receipt;
  }

  close() {
    this.#store.close();
  }
}

export function createSandboxRunActions(
  options: RunActionServiceOptions,
): SandboxRunActions | undefined {
  return options.allowlist.length > 0
    ? new SandboxRunActions(options)
    : undefined;
}

export function registerSandboxRunTools(
  server: McpServer,
  options: RunActionToolOptions,
) {
  const metadataUrl = new URL(options.resourceMetadataUrl).href;
  const securitySchemes = [{ type: "oauth2", scopes: mcpScopes }];
  const annotations = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  };

  function unauthorized(): CallToolResult {
    const text =
      "Connect an account with permission to execute the approved sandbox workflow.";
    return {
      content: [{ type: "text", text }],
      isError: true,
      _meta: {
        "mcp/www_authenticate": [
          `Bearer resource_metadata="${metadataUrl}", scope="${mcpScopes.join(" ")}", error="insufficient_scope", error_description="${text}"`,
        ],
      },
    };
  }

  async function authorized(
    authInfo: AuthInfo | undefined,
    callback: (identity: ClientIdentity) => Promise<CallToolResult>,
  ): Promise<CallToolResult> {
    if (
      !authInfo?.clientId ||
      !mcpScopes.every((scope) => authInfo.scopes.includes(scope))
    )
      return unauthorized();

    try {
      const identity = await options.authorize(authInfo);
      if (!identity) return unauthorized();
      return await callback({ ...identity, clientId: authInfo.clientId });
    } catch (error) {
      if (githubAuthenticationExpired(error)) return unauthorized();
      return {
        content: [{ type: "text", text: failureMessage(error) }],
        isError: true,
      };
    }
  }

  registerAppTool(
    server,
    "prepare_run_action",
    {
      title: "Review a sandbox run action",
      description:
        "Prepare a preview for a configured, non-production GitHub Actions workflow. Nothing runs until the user confirms from the Daggler card.",
      inputSchema: prepareToolInput,
      outputSchema: previewSchema,
      annotations,
      _meta: {
        securitySchemes,
        ui: { resourceUri: options.workflowResourceUri },
      },
    },
    (input, { authInfo }) =>
      authorized(authInfo, async (identity) => {
        const parsed = prepareRunActionSchema.safeParse(input);
        if (!parsed.success)
          throw new RunActionError(
            input.action === "rerun"
              ? "Provide the exact repository, run ID and attempt for a rerun."
              : "Provide the exact repository, workflow ID, ref and configured inputs for a dispatch.",
          );
        const { preview, approvalToken } = await options.actions.prepare(
          identity,
          parsed.data,
        );
        return {
          content: [
            {
              type: "text",
              text: "Review the exact sandbox action in Daggler to approve execution.",
            },
          ],
          structuredContent: preview,
          _meta: { approvalToken },
        };
      }),
  );

  registerAppTool(
    server,
    "confirm_run_action",
    {
      title: "Run the approved sandbox workflow",
      description:
        "Submit the reviewed action only from an explicit confirmation in the Daggler preview. An approval is single-use and cannot be changed.",
      inputSchema: z.strictObject({ approvalToken: tokenSchema }),
      outputSchema: receiptSchema,
      annotations,
      _meta: {
        securitySchemes,
        ui: { resourceUri: options.workflowResourceUri, visibility: ["app"] },
      },
    },
    ({ approvalToken }, { authInfo }) =>
      authorized(authInfo, async (identity) => {
        const receipt = await options.actions.confirm(identity, approvalToken);
        return {
          content: [{ type: "text", text: receipt.message }],
          structuredContent: receipt,
        };
      }),
  );
}
