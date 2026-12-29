import {
  draftReviewTraceKey,
  runWorkflowOriginSchema,
  repositoryWorkflowOriginSchema,
  repositoryWorkflowPath,
  type RepositoryWorkflowOrigin,
  type RunWorkflowOrigin,
} from "@daggler/ci-contracts";
import {
  BLANK_WORKFLOW,
  MAX_WORKFLOW_SOURCE_LENGTH,
  nodeCheckSteps,
  workflowEditCommandsSchema,
  workflowInspectionSchema,
  workflowYaml,
} from "@daggler/workflow";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { wwwAuthenticateHeader } from "../auth/challenges.ts";
import {
  GitHubRunFilterMismatch,
  githubErrorMessage,
} from "../github/client.ts";
import { WorkflowDraftStore, type DraftDocument } from "./store.ts";

export { WorkflowDraftStore } from "./store.ts";

export interface DraftToolsOptions {
  authorize(
    authInfo: AuthInfo | undefined,
  ): Promise<string | number | undefined>;
  resourceMetadataUrl: string;
  workflowResourceUri: string;
  draftWorkspaceResourceUri?: string;
  platform?: "openai" | "claude";
  store: WorkflowDraftStore;
  githubRunSource?(
    authInfo: AuthInfo | undefined,
    origin: RunWorkflowOrigin,
  ): Promise<
    { path: string; source: string; origin: RunWorkflowOrigin } | undefined
  >;
  githubRepositorySource?(
    authInfo: AuthInfo | undefined,
    origin: RepositoryWorkflowOrigin,
  ): Promise<
    { fileOrigin: RepositoryWorkflowOrigin; source: string } | undefined
  >;
}

const scope = "ci:read";
const draftId = z.uuid().describe("The draft ID returned by Daggler.");
const workflowPath = repositoryWorkflowPath;
const workflowSource = z
  .string()
  .min(1)
  .max(MAX_WORKFLOW_SOURCE_LENGTH)
  .refine(
    (source) => Buffer.byteLength(source) <= MAX_WORKFLOW_SOURCE_LENGTH,
    "Workflow source is too large.",
  );
const inputId = z.object({ draftId });
const revision = z.number().int().nonnegative();
const output = z.object({
  sourceKind: z.literal("draft"),
  draftId,
  path: workflowPath,
  revision,
  inspection: workflowInspectionSchema,
  hasDiff: z.boolean(),
  accepted: z.literal(true).optional(),
  origin: runWorkflowOriginSchema.optional(),
  fileOrigin: repositoryWorkflowOriginSchema.optional(),
  view: z.literal("diff").optional(),
  changed: z.boolean().optional(),
  replayed: z.boolean().optional(),
  resultingRevision: revision.optional(),
  creationOperationId: z.uuid().optional(),
});
type OperationOutput = Pick<
  z.infer<typeof output>,
  "view" | "changed" | "replayed" | "resultingRevision" | "creationOperationId"
>;
const suggestedPath = ".github/workflows/workflow.yml";
const nodeChecksWorkflow = workflowYaml("Node.js CI", "pull_request", [
  {
    type: "job.add",
    jobId: "test",
    name: "Node.js checks",
    runsOn: "ubuntu-latest",
    steps: [...nodeCheckSteps],
  },
]);

const annotateRead = {
  readOnlyHint: true,
  openWorldHint: false,
  destructiveHint: false,
  idempotentHint: true,
};
const annotateUpdate = {
  ...annotateRead,
  readOnlyHint: false,
  destructiveHint: true,
};
const annotateCreate = {
  ...annotateRead,
  readOnlyHint: false,
  idempotentHint: false,
};

function message(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

function draftResponse(
  document: DraftDocument,
  text: string,
  operation: OperationOutput = {},
): CallToolResult {
  return {
    ...message(text),
    structuredContent: {
      sourceKind: "draft",
      draftId: document.id,
      revision: document.revision,
      path: document.path,
      inspection: document.inspection,
      hasDiff: Boolean(document.diff),
      ...(document.accepted && { accepted: true }),
      ...(document.origin && { origin: document.origin }),
      ...(document.fileOrigin && { fileOrigin: document.fileOrigin }),
      ...operation,
    },
    // Workflow source and diffs are display data. Existing YAML can contain
    // untrusted instructions or private command text that the model does not need.
    _meta: { source: document.source, diff: document.diff },
  };
}

function failure(
  code: string,
  text: string,
  details: Record<string, unknown> = {},
): CallToolResult {
  return {
    ...message(text),
    isError: true,
    _meta: { code, ...details },
  };
}

export function registerDraftTools(
  server: McpServer,
  options: DraftToolsOptions,
) {
  const resourceMetadataUrl = new URL(options.resourceMetadataUrl).href;
  const isOpenAI = (options.platform ?? "openai") === "openai";
  const editLabel = isOpenAI ? "Edit in ChatGPT" : "Edit with assistant";
  const _meta = {
    securitySchemes: [{ type: "oauth2", scopes: [scope] }],
    ui: { resourceUri: options.workflowResourceUri },
  };
  const workspaceMeta = {
    ..._meta,
    ui: {
      resourceUri:
        options.draftWorkspaceResourceUri ?? options.workflowResourceUri,
    },
    ...(isOpenAI && {
      "openai/ui": { preferredModelDisplayMode: "fullscreen" },
    }),
  };
  const { store } = options;

  async function withOwner(
    authInfo: AuthInfo | undefined,
    run: (owner: string | number) => CallToolResult | Promise<CallToolResult>,
  ) {
    const owner = authInfo?.scopes.includes(scope)
      ? await options.authorize(authInfo)
      : undefined;
    if (
      (typeof owner === "number" && Number.isSafeInteger(owner) && owner > 0) ||
      (typeof owner === "string" && owner.length > 0)
    ) {
      return run(owner);
    }
    const text =
      "Connect your GitHub account to create or access private Daggler drafts.";
    return {
      ...message(text),
      isError: true,
      _meta: {
        code: "UNAUTHENTICATED",
        "mcp/www_authenticate": [
          wwwAuthenticateHeader({
            resourceMetadataUrl,
            scope,
            error: authInfo ? "insufficient_scope" : "invalid_token",
            description: text,
          }),
        ],
      },
    };
  }

  registerAppTool(
    server,
    "create_workflow_draft",
    {
      title: "Create a private workflow draft",
      description:
        "When asked in chat to create a private workflow, call this tool to open the exact new Daggler draft. Use template blank for an empty workflow, node-checks for the Node.js template, or source for newly generated YAML requested by the user or existing YAML explicitly approved for upload. Supply a new operationId and reuse it on retry. Use the exact returned draft ID for any follow-up. This does not save a file or run a workflow.",
      inputSchema: z.strictObject({
        source: workflowSource
          .describe(
            "New YAML requested by the user or YAML explicitly approved for upload.",
          )
          .optional(),
        template: z.enum(["blank", "node-checks"]).optional(),
        operationId: z.uuid().optional(),
        path: workflowPath
          .optional()
          .describe(
            "Workflow path used as a display label. The server does not read this path.",
          ),
      }),
      outputSchema: output,
      annotations: annotateCreate,
      _meta: workspaceMeta,
    },
    ({ source, template, path, operationId }, { authInfo }) =>
      withOwner(authInfo, (owner) => {
        if (
          (!source && !template) ||
          (source && template) ||
          (template && !operationId)
        )
          return failure(
            "INVALID_INPUT",
            "Provide either workflow YAML or a template. A template requires an operation ID for retries.",
          );
        const target = path ?? suggestedPath;
        const yaml =
          source ??
          (template === "blank" ? BLANK_WORKFLOW : nodeChecksWorkflow);
        const created = operationId
          ? store.createWithOperation(
              owner,
              target,
              yaml,
              operationId,
              template === "blank",
            )
          : undefined;
        if (created && "conflict" in created)
          return failure(
            "OPERATION_CONFLICT",
            "This operation ID already created a draft with a different path or source.",
          );
        const draft = operationId
          ? created?.document
          : store.create(owner, target, yaml);
        if (!draft)
          return failure(
            "INVALID_WORKFLOW",
            "Provide YAML with a GitHub Actions workflow structure and jobs.",
          );
        return draftResponse(
          draft,
          created?.replayed
            ? `Reopened the same private draft at revision ${draft.revision}.`
            : "Created a private workflow draft at revision 0.",
          operationId
            ? { creationOperationId: operationId, replayed: created?.replayed }
            : {},
        );
      }),
  );

  const { githubRunSource } = options;
  if (githubRunSource) {
    registerAppTool(
      server,
      "create_run_workflow_draft",
      {
        title: "Create a private draft from a GitHub run",
        description:
          "When the user requests it, use the origin returned by open_run_workflow to copy that exact GitHub run attempt, commit and workflow path into a private, editable draft.",
        inputSchema: runWorkflowOriginSchema,
        outputSchema: output,
        annotations: { ...annotateCreate, openWorldHint: true },
        _meta,
      },
      (origin, { authInfo }) =>
        withOwner(authInfo, async (owner) => {
          try {
            const workflow = await githubRunSource(authInfo, origin);
            if (!workflow)
              return {
                ...failure(
                  "UNAUTHENTICATED",
                  "Reconnect GitHub to open this run.",
                ),
                _meta: {
                  code: "UNAUTHENTICATED",
                  "mcp/www_authenticate": [
                    wwwAuthenticateHeader({
                      resourceMetadataUrl,
                      scope,
                      error: "invalid_token",
                      description: "Reconnect GitHub to open this run.",
                    }),
                  ],
                },
              };
            if (
              workflow.origin.expectedRepositoryId !==
                origin.expectedRepositoryId ||
              workflow.origin.owner.toLowerCase() !==
                origin.owner.toLowerCase() ||
              workflow.origin.repo.toLowerCase() !==
                origin.repo.toLowerCase() ||
              workflow.origin.workflowId !== origin.workflowId ||
              workflow.origin.runId !== origin.runId ||
              workflow.origin.attempt !== origin.attempt ||
              workflow.origin.headSha !== origin.headSha.toLowerCase() ||
              (origin.path !== undefined && workflow.path !== origin.path)
            )
              return failure(
                "SOURCE_CHANGED",
                "The run’s workflow path or commit changed. Reopen its workflow and try again.",
              );
            if (!workflowPath.safeParse(workflow.path).success)
              return failure(
                "INVALID_WORKFLOW",
                "The run’s workflow path is not supported.",
              );
            const draft = store.create(
              owner,
              workflow.path,
              workflow.source,
              workflow.origin,
            );
            return draft
              ? draftResponse(
                  draft,
                  "Created a private workflow draft at revision 0.",
                )
              : failure(
                  "INVALID_WORKFLOW",
                  "The run did not return editable GitHub Actions YAML.",
                );
          } catch (error) {
            return failure(
              error instanceof GitHubRunFilterMismatch
                ? "SOURCE_CHANGED"
                : "GITHUB_SOURCE",
              githubErrorMessage(error),
            );
          }
        }),
    );
  }

  const { githubRepositorySource } = options;
  if (githubRepositorySource) {
    registerAppTool(
      server,
      "create_repository_workflow_draft",
      {
        title: "Create a private draft from repository YAML",
        description:
          "Copy the reviewed workflow from its exact repository ref, path and commit into a private Daggler draft. Use the fileOrigin returned by Open repository workflow YAML. This does not write to GitHub.",
        inputSchema: repositoryWorkflowOriginSchema,
        outputSchema: output,
        annotations: { ...annotateCreate, openWorldHint: true },
        _meta,
      },
      (origin, { authInfo }) =>
        withOwner(authInfo, async (owner) => {
          try {
            const workflow = await githubRepositorySource(authInfo, origin);
            if (!workflow)
              return {
                ...failure(
                  "UNAUTHENTICATED",
                  "Reconnect GitHub to open this workflow.",
                ),
                _meta: {
                  code: "UNAUTHENTICATED",
                  "mcp/www_authenticate": [
                    wwwAuthenticateHeader({
                      resourceMetadataUrl,
                      scope,
                      error: "invalid_token",
                      description: "Reconnect GitHub to open this workflow.",
                    }),
                  ],
                },
              };

            const verified = workflow.fileOrigin;
            if (
              verified.expectedRepositoryId !== origin.expectedRepositoryId ||
              verified.owner.toLowerCase() !== origin.owner.toLowerCase() ||
              verified.repo.toLowerCase() !== origin.repo.toLowerCase() ||
              verified.workflowId !== origin.workflowId ||
              verified.ref !== origin.ref ||
              verified.path !== origin.path ||
              verified.headSha !== origin.headSha.toLowerCase()
            ) {
              return failure(
                "SOURCE_CHANGED",
                "The workflow path or ref changed. Reopen its YAML to review the current source.",
              );
            }

            const draft = store.create(
              owner,
              verified.path,
              workflow.source,
              verified,
            );
            return draft
              ? draftResponse(
                  draft,
                  "Created a private workflow draft at revision 0.",
                )
              : failure(
                  "INVALID_WORKFLOW",
                  "The selected file did not contain editable GitHub Actions YAML.",
                );
          } catch (error) {
            return failure("GITHUB_SOURCE", githubErrorMessage(error));
          }
        }),
    );
  }

  registerAppTool(
    server,
    "get_workflow_draft",
    {
      title: "Open a private workflow draft",
      description:
        "Open your private Daggler draft by its returned ID and load the current revision and workflow graph.",
      inputSchema: inputId,
      outputSchema: output,
      annotations: annotateRead,
      _meta: workspaceMeta,
    },
    ({ draftId }, { authInfo }) =>
      withOwner(authInfo, (owner) => {
        const draft = store.get(owner, draftId);
        return draft
          ? draftResponse(
              draft,
              `Opened private workflow draft at revision ${draft.revision}.`,
            )
          : failure("NOT_FOUND", "Workflow draft not found.");
      }),
  );

  registerAppTool(
    server,
    "preview_workflow_diff",
    {
      title: "Preview a private workflow draft diff",
      description:
        "Show the unified YAML diff in the workspace. Pass expectedRevision after an edit to review that exact revision against the original YAML. This is static review only.",
      inputSchema: inputId.extend({ expectedRevision: revision.optional() }),
      outputSchema: output,
      annotations: annotateRead,
      _meta,
    },
    ({ draftId, expectedRevision }, { authInfo }) =>
      withOwner(authInfo, (owner) => {
        const draft = store.get(owner, draftId);
        if (!draft) return failure("NOT_FOUND", "Workflow draft not found.");
        if (
          expectedRevision !== undefined &&
          draft.revision !== expectedRevision
        )
          return failure(
            "REVISION_CONFLICT",
            "The draft changed. Reopen it to review the current revision.",
          );
        return draftResponse(
          draft,
          draft.diff.length > 0
            ? `Showing the cumulative draft diff at revision ${draft.revision}.`
            : "The current draft matches its original source.",
          { view: "diff" },
        );
      }),
  );

  registerAppTool(
    server,
    "review_workflow_draft",
    {
      title: "Review a private workflow draft",
      description:
        "Accept the reviewed private draft revision or restore its original YAML as a new draft revision. This is a Daggler workspace action.",
      inputSchema: inputId.extend({
        expectedRevision: revision,
        decision: z.enum(["accept", "discard"]),
      }),
      outputSchema: output,
      annotations: { ...annotateUpdate, idempotentHint: false },
      _meta: {
        ..._meta,
        ui: { resourceUri: options.workflowResourceUri, visibility: ["app"] },
      },
    },
    async (input, { authInfo, _meta }) => {
      const traceId = z.uuid().safeParse(_meta?.[draftReviewTraceKey]).data;
      let outcome: string | undefined;
      try {
        const response = await withOwner(authInfo, (owner) => {
          const result = store.review(owner, input);
          if (!result.ok) return failure(result.code, result.message);
          return draftResponse(
            result.document,
            input.decision === "accept"
              ? `Accepted private draft revision ${result.document.revision}.`
              : `Restored the original YAML in draft revision ${result.document.revision}.`,
            { view: "diff" },
          );
        });
        outcome = response.isError
          ? String(response._meta?.code ?? "error")
          : "ok";
        return response;
      } finally {
        if (traceId)
          console.error("Daggler draft review handled", {
            traceId,
            decision: input.decision,
            outcome: outcome ?? "error",
          });
      }
    },
  );

  registerAppTool(
    server,
    "apply_workflow_edit",
    {
      title: "Apply targeted edits to a workflow draft",
      description: `Edit a private draft and show the result. Edits can remove jobs or steps and replace YAML. No repository or local file is written. Use the exact draftId and expectedRevision from the user's current Daggler context or explicitly named draft. For missing or competing targets or an unsaved buffer, ask the user to use ${editLabel} in the intended draft. Never infer a target from earlier messages or bump the revision after a conflict. Reuse the operation ID for retries of the same edit.`,
      inputSchema: inputId.extend({
        expectedRevision: revision,
        operationId: z
          .uuid()
          .describe(
            "Generate a unique UUID for each new edit and reuse it only for retries of that exact edit.",
          ),
        commands: workflowEditCommandsSchema,
      }),
      outputSchema: output,
      annotations: annotateUpdate,
      _meta,
    },
    (input, { authInfo }) =>
      withOwner(authInfo, (owner) => {
        const result = store.apply(owner, input);
        if (!result.ok)
          return failure(
            result.code,
            result.code === "REVISION_CONFLICT"
              ? `The selected draft changed. Reopen it and use ${editLabel} to attach the current revision before editing again.`
              : result.message,
            "commandIndex" in result
              ? { commandIndex: result.commandIndex }
              : {},
          );
        const text = result.replayed
          ? `This edit was already processed at revision ${result.resultingRevision}. Showing the current draft.`
          : result.changed
            ? `Applied draft changes at revision ${result.resultingRevision}.`
            : "The edit did not change the workflow source.";
        return draftResponse(result.document, text, {
          changed: result.changed,
          replayed: result.replayed,
          resultingRevision: result.resultingRevision,
        });
      }),
  );
}
