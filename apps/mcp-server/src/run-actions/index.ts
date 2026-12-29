import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { wwwAuthenticateHeader } from "../auth/challenges.ts";
import { canonicalJson, sha256Hex } from "../crypto.ts";
import {
  GitHubActions,
  githubAuthenticationExpired,
  githubErrorMessage,
  githubRequestStatus,
} from "../github/client.ts";
import {
  boundRunActionSchema,
  prepareRunActionSchema,
  previewSchema,
  receiptSchema,
  repositoryInput,
  githubId,
  runActionRefName,
  runActionReviewedSha,
  type BoundRunAction,
  type PrepareRunAction,
  type RunActionReceipt,
  type LiveRun,
  type SandboxControls,
  type PublishReceipt,
  type RepositoryWorkflowOrigin,
} from "@daggler/ci-contracts";
import { readFieldValues } from "@daggler/workflow";
import {
  manualDispatchInputs,
  manualInputChoices,
  reviewedManualInputs,
} from "./dispatch.ts";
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
    .describe("Required for a dispatch. The branch or tag to run."),
  publicationApprovalId: dispatchShape.publicationApprovalId,
  sourcePath: dispatchShape.sourcePath,
  inputs: dispatchShape.inputs
    .unwrap()
    .optional()
    .describe("The declared workflow inputs to review."),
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
  actions: GitHubRunActions;
  authorize(authInfo: AuthInfo | undefined): Promise<Identity | undefined>;
  authorizeGrant?(
    authInfo: AuthInfo | undefined,
  ): Promise<{ id: string; identity: Identity } | undefined>;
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

function verifiedRepositoryRun(
  run: Awaited<ReturnType<GitHubActions["getRerunState"]>>,
) {
  return (
    run.runRepositoryId === run.repositoryId &&
    run.sourceRepositoryId === run.repositoryId &&
    githubId.safeParse(run.workflowId).success &&
    runActionRefName.safeParse(run.ref).success &&
    runActionReviewedSha.safeParse(run.headSha).success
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

class GitHubRunActions {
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
    const trigger = readFieldValues(source).on;
    const declaresDispatch =
      trigger === "workflow_dispatch" ||
      (Array.isArray(trigger) && trigger.includes("workflow_dispatch")) ||
      (trigger !== null &&
        typeof trigger === "object" &&
        Object.hasOwn(trigger, "workflow_dispatch"));
    if (!declaresDispatch) return;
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
    if (!policy?.dispatch) {
      // A deployment may keep extra restrictions for a previously configured repository.
      if (this.#allowlist.some((candidate) => compareRepo(candidate, origin)))
        return;
      const github = new GitHubActions(identity.accessToken, {
        fetch: this.#fetch,
      });
      const live = await github.getManualDispatchWorkflow({
        ...origin,
        sourcePath: origin.path,
      });
      if (
        live.repositoryId !== origin.expectedRepositoryId ||
        live.headSha !== origin.headSha
      )
        return;
      const choices = manualInputChoices(manualDispatchInputs(live.source));
      return choices && { workflowId: live.workflowId, ref: live.ref, choices };
    }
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

  // Reading an attempt does not create an approval. Only return rerun controls
  // for the current completed attempt in a repository with Actions write access.
  async controlsForRun(
    identity: Identity,
    repository: { owner: string; repo: string },
    run: LiveRun,
  ): Promise<SandboxControls | undefined> {
    if (run.status !== "completed") return;
    const github = new GitHubActions(identity.accessToken, {
      fetch: this.#fetch,
    });
    const live = await github.getRerunState({
      ...repository,
      runId: run.id,
    });
    if (
      live.runId !== run.id ||
      live.attempt !== run.attempt ||
      live.status !== "completed" ||
      live.ref !== run.branch ||
      live.headSha !== run.headSha ||
      (run.workflowId !== undefined && live.workflowId !== run.workflowId) ||
      !verifiedRepositoryRun(live)
    )
      return;
    const repoAllowlisted = this.#allowlist.some((candidate) =>
      compareRepo(candidate, repository),
    );
    const policy = this.#allowlist.find(
      (candidate) =>
        compareRepo(candidate, repository) &&
        candidate.workflowId === live.workflowId &&
        candidate.repositoryId === live.repositoryId &&
        candidate.ref === live.ref &&
        candidate.headSha === live.headSha,
    );
    const rerun = !repoAllowlisted || Boolean(policy?.rerun);
    const dispatch = policy?.dispatch
      ? {
          workflowId: policy.workflowId,
          ref: policy.ref,
          choices: policy.dispatch.inputs,
        }
      : undefined;
    if (!rerun && !dispatch) return;
    return { rerun, dispatch };
  }

  async #resolve(
    github: GitHubActions,
    input: PrepareRunAction,
    userId: number,
  ): Promise<BoundRunAction> {
    const repo = normalizedRepository(input.owner, input.repo);
    if (input.action === "rerun") {
      const run = await github.getRerunState({ ...repo, runId: input.runId });
      if (
        run.runId !== input.runId ||
        run.attempt !== input.attempt ||
        run.status !== "completed"
      ) {
        throw new RunActionError(
          "The selected attempt is no longer the latest completed attempt. Inspect the run again before requesting approval.",
        );
      }
      if (!verifiedRepositoryRun(run) || !run.ref) {
        throw new RunActionError(
          "GitHub could not verify the original run, its source repository, and its exact commit.",
        );
      }
      const repoAllowlisted = this.#allowlist.some((candidate) =>
        compareRepo(candidate, repo),
      );
      if (
        repoAllowlisted &&
        !this.#allowlist.some(
          (candidate) =>
            compareRepo(candidate, repo) &&
            candidate.repositoryId === run.repositoryId &&
            candidate.workflowId === run.workflowId &&
            candidate.ref === run.ref &&
            candidate.headSha === run.headSha &&
            candidate.rerun === true,
        )
      ) {
        throw new RunActionError(
          "This repository, workflow, ref and commit is not approved for sandbox rerun.",
        );
      }
      const job = input.jobId
        ? await github.verifyRerunJob({
            ...repo,
            runId: input.runId,
            attempt: input.attempt,
            headSha: run.headSha,
            jobId: input.jobId,
          })
        : undefined;
      return {
        ...repo,
        action: "rerun",
        repositoryId: run.repositoryId,
        workflowId: run.workflowId,
        ref: run.ref,
        headSha: run.headSha,
        runId: input.runId,
        attempt: input.attempt,
        ...(job && { job }),
      };
    }

    const allowed = this.#allowlist.filter((policy) =>
      compareRepo(policy, input),
    );
    if (
      input.ref
        .replace(/^refs\/(?:heads|tags)\//, "")
        .startsWith("daggler/publish/") &&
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
    if (!allowed.length && !publication) {
      const live = await github.getManualDispatchWorkflow({
        ...repo,
        ...input,
      });
      const inputs = reviewedManualInputs(
        manualDispatchInputs(live.source),
        input.inputs,
      );
      return {
        ...repo,
        action: "dispatch",
        repositoryId: live.repositoryId,
        workflowId: live.workflowId,
        ref: live.ref,
        headSha: live.headSha,
        sourcePath: live.path,
        inputs,
      };
    }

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
    const target = boundRunActionSchema.safeParse(
      await this.#resolve(github, input, identity.userId),
    );
    if (!target.success)
      throw new RunActionError(
        "The GitHub response did not identify a supported run target.",
      );
    return this.#store.create(
      identity.userId,
      identity.clientId,
      target.data,
      this.#now(),
    );
  }

  async confirm(
    identity: ClientIdentity,
    token: string,
    reauthorize?: () => Promise<ClientIdentity | undefined>,
  ): Promise<RunActionReceipt> {
    const approval = this.#store.consume(
      token,
      identity.userId,
      identity.clientId,
      this.#now(),
    );
    if (!approval)
      throw new RunActionError(
        "This approval expired, was already used, or belongs to a different GitHub connection.",
      );

    let github = new GitHubActions(identity.accessToken, {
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
      current.owner !== target.owner ||
      current.repo !== target.repo ||
      current.action !== target.action ||
      current.repositoryId !== target.repositoryId ||
      current.workflowId !== target.workflowId ||
      current.ref !== target.ref ||
      current.headSha.toLowerCase() !== target.headSha.toLowerCase() ||
      (target.action === "rerun" &&
        (current.action !== "rerun" ||
          current.runId !== target.runId ||
          current.attempt !== target.attempt ||
          current.job?.id !== target.job?.id ||
          current.job?.name !== target.job?.name)) ||
      (target.action === "dispatch" &&
        (current.action !== "dispatch" ||
          current.sourcePath !== target.sourcePath ||
          current.publicationApprovalId !== target.publicationApprovalId ||
          canonicalJson(current.inputs) !== canonicalJson(target.inputs)))
    ) {
      throw new RunActionError(
        "The GitHub target changed after review. Prepare a new approval.",
      );
    }
    if (reauthorize) {
      const refreshed = await reauthorize();
      if (
        !refreshed ||
        refreshed.userId !== identity.userId ||
        refreshed.clientId !== identity.clientId
      ) {
        throw new RunActionError(
          "The GitHub connection changed before execution. Reconnect and prepare a new approval.",
        );
      }
      if (approval.expires <= this.#now()) {
        throw new RunActionError(
          "The approval expired during provider verification. Prepare a new approval.",
        );
      }
      github = new GitHubActions(refreshed.accessToken, {
        fetch: this.#fetch,
      });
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
          ? await github.postJobRerun({
              ...target,
              jobId: target.job.id,
            })
          : await github.postRerun(target);
        if (githubStatus === 201) {
          status = "accepted";
          message = target.job
            ? "GitHub accepted the rerun request for the selected job and its dependent jobs at the original workflow commit."
            : "GitHub accepted the rerun request for the original workflow commit.";
        }
      } else {
        const qualified =
          target.ref.startsWith("refs/heads/") ||
          target.ref.startsWith("refs/tags/");
        const response = await github.postSandboxDispatch({
          ...target,
          ref: qualified
            ? target.ref.replace(/^refs\/(?:heads|tags)\//, "")
            : target.ref,
        });
        githubStatus = response.status;
        if (
          target.publicationApprovalId &&
          (githubStatus === 200 || githubStatus === 204)
        ) {
          message =
            "GitHub returned no verified run at the published commit. Check for a matching run in the publication receipt.";
          if (response.runId) {
            attempt = await github
              .verifyDispatchRun(target, response.runId)
              .catch(() => undefined);
            if (attempt) {
              runId = response.runId;
              status = "accepted";
              message =
                "GitHub verified the dispatched run and attempt at the published commit.";
            }
          }
        } else if (
          qualified &&
          ((githubStatus === 200 && Boolean(response.runId)) ||
            githubStatus === 204)
        ) {
          status = "accepted";
          runId = response.runId ?? null;
          if (runId)
            attempt = await github
              .verifyDispatchRun(target, runId)
              .catch(() => undefined);
          message = attempt
            ? "GitHub accepted the dispatch and verified the resulting attempt at the reviewed commit."
            : "GitHub accepted the dispatch. Match the resulting run and commit in GitHub.";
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
): GitHubRunActions {
  return new GitHubRunActions(options);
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
    openWorldHint: true,
  };

  function unauthorized(): CallToolResult {
    const text =
      "Connect with permission to run GitHub Actions in this repository.";
    return {
      content: [{ type: "text", text }],
      isError: true,
      _meta: {
        "mcp/www_authenticate": [
          wwwAuthenticateHeader({
            resourceMetadataUrl: metadataUrl,
            scope: mcpScopes.join(" "),
            error: "insufficient_scope",
            description: text,
          }),
        ],
      },
    };
  }

  async function resolveClientIdentity(
    authInfo: AuthInfo | undefined,
  ): Promise<ClientIdentity | undefined> {
    if (
      !authInfo?.clientId ||
      !mcpScopes.every((scope) => authInfo.scopes.includes(scope))
    )
      return undefined;
    if (options.authorizeGrant) {
      const grant = await options.authorizeGrant(authInfo);
      if (!grant) return undefined;
      return {
        ...grant.identity,
        clientId: sha256Hex(JSON.stringify([authInfo.clientId, grant.id])),
      };
    }
    const identity = await options.authorize(authInfo);
    return identity && { ...identity, clientId: authInfo.clientId };
  }

  async function authorized(
    authInfo: AuthInfo | undefined,
    callback: (identity: ClientIdentity) => Promise<CallToolResult>,
  ): Promise<CallToolResult> {
    try {
      const identity = await resolveClientIdentity(authInfo);
      if (!identity) return unauthorized();
      return await callback(identity);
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
      title: "Review a GitHub Actions run",
      description:
        "Prepare a GitHub Actions rerun or manual dispatch for review. Provide owner, repo and action. For rerun, supply runId and the latest completed attempt. Optionally use jobId for a failed job and its dependents. For dispatch, supply workflowId, a branch or tag ref and any required inputs. Use sourcePath to check the workflow path and publicationApprovalId for Daggler publication branches. This tool verifies the target and saves an expiring preview. It does not start a run. The user must confirm separately in Daggler.",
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
              : "Provide the exact repository, workflow ID, branch or tag, and workflow inputs for a dispatch.",
          );
        const { preview, approvalToken } = await options.actions.prepare(
          identity,
          parsed.data,
        );
        return {
          content: [
            {
              type: "text",
              text: "Review the exact GitHub Actions target in Daggler to approve execution.",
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
      title: "Run the approved GitHub Actions workflow",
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
        const receipt = await options.actions.confirm(
          identity,
          approvalToken,
          () => resolveClientIdentity(authInfo),
        );
        return {
          content: [{ type: "text", text: receipt.message }],
          structuredContent: receipt,
        };
      }),
  );
}
