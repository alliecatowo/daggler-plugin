import type { DatabaseSync } from "node:sqlite";
import {
  preparePublishSchema,
  publishPreviewSchema,
  publishReceiptSchema,
  publishTargetSchema,
  type PublishPreview,
  type PublishReceipt,
  type SandboxPublishPolicy,
  type SandboxControls,
} from "@daggler/ci-contracts";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { sandboxPublicationTriggers } from "@daggler/workflow";
import { ApprovalStore } from "../approvals/store.ts";
import { wwwAuthenticateHeader } from "../auth/challenges.ts";
import {
  DAGGLER_CI_PUBLISH_SCOPE,
  type GitHubIdentity,
} from "../auth/provider.ts";
import { sha256Hex } from "../crypto.ts";
import { openDatabase } from "../db.ts";
import type { WorkflowDraftStore } from "../drafts/store.ts";
import {
  GitHubActions,
  GitHubToolError,
  githubAuthenticationExpired,
  githubErrorMessage,
} from "../github/client.ts";

const approvalTarget = publishTargetSchema.extend({
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
});
type BoundPublication = z.infer<typeof approvalTarget>;
type Owner = { identity: GitHubIdentity; connection: string };

function digest(value: string) {
  return sha256Hex(value);
}

export class SandboxPublisher {
  private readonly db: DatabaseSync;
  private readonly approvals: ApprovalStore<BoundPublication>;
  private readonly policy: SandboxPublishPolicy;
  private readonly drafts: Pick<WorkflowDraftStore, "get">;
  private readonly providerFetch: typeof fetch | undefined;
  private readonly now: () => number;

  constructor(
    databasePath: string,
    policy: SandboxPublishPolicy,
    drafts: Pick<WorkflowDraftStore, "get">,
    providerFetch?: typeof fetch,
    now = Date.now,
  ) {
    this.policy = policy;
    this.drafts = drafts;
    this.providerFetch = providerFetch;
    this.now = now;
    this.db = openDatabase(databasePath);
    this.approvals = new ApprovalStore(this.db, "publish", (target) =>
      approvalTarget.parse(target),
    );
  }

  private getDraft(owner: Owner, id: string, revision: number) {
    const draft = this.drafts.get(owner.identity.userId, id);
    const origin = draft?.origin ?? draft?.fileOrigin;
    if (
      !origin ||
      !draft ||
      draft.revision !== revision ||
      !draft.diff ||
      draft.inspection.kind !== "workflow" ||
      draft.inspection.diagnostics.some(
        ({ severity }) => severity === "error",
      ) ||
      (origin.expectedRepositoryId !== undefined &&
        origin.expectedRepositoryId !== this.policy.repositoryId) ||
      origin.owner.toLowerCase() !== this.policy.owner.toLowerCase() ||
      origin.repo.toLowerCase() !== this.policy.repo.toLowerCase() ||
      origin.headSha.toLowerCase() !== this.policy.baseSha.toLowerCase() ||
      draft.path !== this.policy.path
    ) {
      throw new GitHubToolError(
        "Open the current edited workflow draft from the reviewed sandbox base, fix any validation errors, and review publication again.",
      );
    }
    return draft;
  }

  async prepare(owner: Owner, input: z.infer<typeof preparePublishSchema>) {
    const draft = this.getDraft(owner, input.draftId, input.expectedRevision);
    const target = {
      ...this.policy,
      branch: `daggler/publish/${draft.id}-${draft.revision}`,
      draftId: draft.id,
      revision: draft.revision,
    };
    const github = new GitHubActions(owner.identity.accessToken, {
      fetch: this.providerFetch,
    });
    await github.verifySandboxWorkflow(
      this.policy,
      target.branch,
      draft.source,
    );
    const record = this.approvals.create(
      owner.identity.userId,
      owner.connection,
      { ...target, sourceHash: digest(draft.source) },
      this.now(),
    );
    const preview: PublishPreview = {
      kind: "github-publish-preview",
      approvalId: record.approvalId,
      expiresAt: new Date(record.expires).toISOString(),
      target,
    };
    return { preview, approvalToken: record.approvalToken, diff: draft.diff };
  }

  async confirm(
    owner: Owner,
    token: string,
    reauthorize: () => Promise<Owner | undefined>,
  ): Promise<PublishReceipt> {
    const record = this.approvals.consume(
      token,
      owner.identity.userId,
      owner.connection,
      this.now(),
    );
    if (!record)
      throw new GitHubToolError(
        "This publish approval expired, was used, or belongs to another connection.",
      );
    const { sourceHash, ...target } = record.target;
    const policyMatches = (
      Object.keys(this.policy) as (keyof SandboxPublishPolicy)[]
    ).every((key) => this.policy[key] === target[key]);
    if (!policyMatches)
      throw new GitHubToolError(
        "The reviewed sandbox publication policy changed.",
      );

    const draft = this.getDraft(owner, target.draftId, target.revision);
    if (digest(draft.source) !== sourceHash)
      throw new GitHubToolError(
        "The reviewed source changed. Prepare a new approval.",
      );
    const current = await reauthorize();
    if (
      current?.connection !== owner.connection ||
      current.identity.userId !== owner.identity.userId
    ) {
      throw new GitHubToolError(
        "The publish connection changed before staging. Reconnect and prepare a new approval.",
      );
    }
    if (
      record.expires <= this.now() ||
      digest(this.getDraft(current, target.draftId, target.revision).source) !==
        sourceHash
    ) {
      throw new GitHubToolError(
        "The draft or approval changed before staging. Prepare a new approval.",
      );
    }
    const github = new GitHubActions(current.identity.accessToken, {
      fetch: this.providerFetch,
    });
    const commitSha = await github.stageSandboxWorkflow(
      this.policy,
      target.branch,
      draft.source,
    );
    await github.verifySandboxPublishBase(this.policy);
    const refreshed = await reauthorize();
    if (
      refreshed?.connection !== owner.connection ||
      refreshed.identity.userId !== owner.identity.userId
    ) {
      throw new GitHubToolError(
        "The publish connection changed before branch creation. Reconnect and prepare a new approval.",
      );
    }
    if (
      record.expires <= this.now() ||
      digest(
        this.getDraft(refreshed, target.draftId, target.revision).source,
      ) !== sourceHash
    )
      throw new GitHubToolError(
        "The draft or approval changed before branch creation. Prepare a new approval.",
      );

    const receipt: PublishReceipt = {
      kind: "github-publish-receipt",
      approvalId: record.approvalId,
      target,
      status: "unknown",
      commitSha,
      url: `https://github.com/${target.owner}/${target.repo}/tree/${target.branch}`,
      ...(sandboxPublicationTriggers(draft.source, target.branch)?.has(
        "workflow_dispatch",
      ) && { dispatchEligible: true }),
    };
    this.approvals.saveReceipt(receipt.approvalId, receipt);
    const currentGitHub = new GitHubActions(refreshed.identity.accessToken, {
      fetch: this.providerFetch,
    });
    if (
      await currentGitHub.createSandboxPublicationBranch(
        this.policy,
        target.branch,
        commitSha,
      )
    ) {
      receipt.status = "published";
      this.approvals.saveReceipt(receipt.approvalId, receipt);
    }
    return receipt;
  }

  close() {
    this.db.close();
  }

  publishedReceipt(approvalId: string, userId: number) {
    const receipt = publishReceiptSchema.safeParse(
      this.approvals.readReceipt(approvalId, userId),
    ).data;
    return receipt?.status === "published" ? receipt : undefined;
  }
}

export function registerSandboxPublishTools(
  server: McpServer,
  options: {
    publisher: SandboxPublisher;
    authorize(
      authInfo: AuthInfo | undefined,
    ): Promise<{ id: string; identity: GitHubIdentity } | undefined>;
    resourceMetadataUrl: string;
    workflowResourceUri: string;
    dispatchControls?(receipt: PublishReceipt): SandboxControls["dispatch"];
  },
) {
  const scope = DAGGLER_CI_PUBLISH_SCOPE;
  const metadataUrl = new URL(options.resourceMetadataUrl).href;
  const securitySchemes = [{ type: "oauth2", scopes: [scope] }];
  const resourceUri = options.workflowResourceUri;

  async function linkedOwner(
    auth: AuthInfo | undefined,
  ): Promise<Owner | undefined> {
    if (!auth?.clientId || !auth.scopes.includes(scope)) return;
    const grant = await options.authorize(auth);
    if (grant)
      return {
        identity: grant.identity,
        connection: digest(JSON.stringify([auth.clientId, grant.id])),
      };
  }

  async function authorized(
    auth: AuthInfo | undefined,
    action: (owner: Owner) => Promise<CallToolResult>,
  ): Promise<CallToolResult> {
    try {
      const owner = await linkedOwner(auth);
      if (owner) return await action(owner);
    } catch (error) {
      if (!githubAuthenticationExpired(error)) {
        return {
          isError: true,
          content: [{ type: "text", text: githubErrorMessage(error) }],
        };
      }
    }
    const text =
      "Connect with sandbox publication permission to publish a workflow draft.";
    return {
      isError: true,
      content: [{ type: "text", text }],
      _meta: {
        "mcp/www_authenticate": [
          wwwAuthenticateHeader({
            resourceMetadataUrl: metadataUrl,
            scope,
            error: auth ? "insufficient_scope" : "invalid_token",
            description: text,
          }),
        ],
      },
    };
  }

  registerAppTool(
    server,
    "prepare_workflow_publish",
    {
      title: "Review sandbox workflow publication",
      description:
        "When requested, show the exact private draft diff and new sandbox branch for user review.",
      inputSchema: preparePublishSchema,
      outputSchema: publishPreviewSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      _meta: { securitySchemes, ui: { resourceUri } },
    },
    (input, { authInfo }) =>
      authorized(authInfo, async (owner) => {
        const { preview, approvalToken, diff } =
          await options.publisher.prepare(owner, input);
        return {
          content: [
            {
              type: "text",
              text: "Review the exact draft diff and sandbox branch in Daggler.",
            },
          ],
          structuredContent: preview,
          _meta: { approvalToken, diff },
        };
      }),
  );

  registerAppTool(
    server,
    "confirm_workflow_publish",
    {
      title: "Publish the approved sandbox workflow draft",
      description:
        "Create the reviewed branch from an explicit confirmation in the Daggler preview.",
      inputSchema: z.strictObject({
        approvalToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      }),
      outputSchema: publishReceiptSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      _meta: { securitySchemes, ui: { resourceUri, visibility: ["app"] } },
    },
    ({ approvalToken }, { authInfo }) =>
      authorized(authInfo, async (owner) => {
        const receipt = await options.publisher.confirm(
          owner,
          approvalToken,
          () => linkedOwner(authInfo),
        );
        const dispatch =
          receipt.status === "published"
            ? options.dispatchControls?.(receipt)
            : undefined;
        return {
          content: [
            {
              type: "text",
              text:
                receipt.status === "published"
                  ? "GitHub confirmed the new branch and commit."
                  : "GitHub did not confirm the branch. Check the exact branch and commit before preparing another publication.",
            },
          ],
          structuredContent: dispatch ? { ...receipt, dispatch } : receipt,
        };
      }),
  );
}
