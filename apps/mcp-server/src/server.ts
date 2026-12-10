import { readFile } from "node:fs/promises";
import {
  inspectWorkflow,
  MAX_WORKFLOW_SOURCE_LENGTH,
  WORKFLOW_EXAMPLE,
  workflowInspectionSchema,
} from "@daggler/workflow";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import {
  OpenAIFileEntrypointInputSchema,
  OpenAIUiResourceMetadataSchema,
  OpenAIUiToolMetadataSchema,
} from "@openai/mcp-extensions";
import { z } from "zod";
import {
  newWorkflowShortcut,
  registerWorkflowBuilder,
} from "./workflow-builder.ts";
import { registerCreateWorkflowFile } from "./workflow-file.ts";
import { registerLocalCatalog } from "./local/catalog.ts";
import { registerLocalRunTools } from "./local/tools.ts";
import {
  registerWorkflowEnvironment,
  workflowEnvironment,
} from "./actionlint.ts";
import type { DagglerAuth } from "./auth/index.ts";
import { registerDraftTools, type WorkflowDraftStore } from "./drafts/index.ts";
import { GitHubActions, GitHubToolError } from "./github/client.ts";
import { registerGitHubTools } from "./github/tools.ts";
import { registerGitHubNativeExtensions } from "./native/index.ts";
import { registerRepositorySettings } from "./native/repository-settings.ts";
import {
  registerSandboxPublishTools,
  type SandboxPublisher,
} from "./publish/index.ts";
import {
  registerSandboxRunTools,
  type createSandboxRunActions,
} from "./run-actions/index.ts";

export const WORKFLOW_RESOURCE_URI = "ui://daggler/workflow.html";
const defaultUi = new URL("../../chatgpt-ui/dist/index.html", import.meta.url);

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export function createMcpServer({
  uiFile = defaultUi,
  local = false,
  auth,
  drafts,
  runActions,
  publisher,
}: {
  uiFile?: URL;
  local?: boolean;
  auth?: DagglerAuth;
  drafts?: WorkflowDraftStore;
  runActions?: ReturnType<typeof createSandboxRunActions>;
  publisher?: SandboxPublisher;
} = {}) {
  const server = new McpServer(
    { name: "daggler", version: "0.1.0" },
    {
      instructions:
        "Daggler inspects GitHub Actions workflow definitions. Example data is a fixture. " +
        "Validation is static and provides no evidence of a GitHub run.",
    },
  );

  const workspaceRoot = local ? process.env.DAGGLER_LOCAL_WORKSPACE : undefined;
  if (workspaceRoot) {
    registerCreateWorkflowFile(server, workspaceRoot);
    registerLocalCatalog(server, workspaceRoot);
    registerLocalRunTools(server, {
      workspaceRoot,
      image: process.env.DAGGLER_ACT_IMAGE,
    });
  }
  registerWorkflowBuilder(server, WORKFLOW_RESOURCE_URI, Boolean(drafts));
  registerWorkflowEnvironment(server, local, Boolean(workspaceRoot));

  registerAppResource(
    server,
    "daggler-workflow",
    WORKFLOW_RESOURCE_URI,
    { description: "GitHub Actions workflow graph and static diagnostics" },
    async () => {
      const text = await readFile(uiFile, "utf8").catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") {
            throw new McpError(
              ErrorCode.InternalError,
              "Build the Daggler UI with mise run build.",
            );
          }
          throw error;
        },
      );

      const environment = await workflowEnvironment(
        local,
        Boolean(workspaceRoot),
      );
      const tag = `<meta name="daggler-environment" content='${JSON.stringify(environment)}'>`;
      return {
        contents: [
          {
            uri: WORKFLOW_RESOURCE_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: text.replace("<head>", "<head>" + tag),
            _meta: {
              "openai/ui": OpenAIUiResourceMetadataSchema.parse({
                availableDisplayModes: ["inline", "fullscreen", "pip"],
                preferredDisplayMode: "inline",
              }),
            },
          },
        ],
      };
    },
  );

  registerAppTool(
    server,
    "open_workflow_workspace",
    {
      title: "Daggler",
      description:
        "Open Daggler to browse workflows, choose a local YAML file, or start a new workflow.",
      inputSchema: z.object({}),
      annotations: readOnly,
      _meta: {
        ui: { resourceUri: WORKFLOW_RESOURCE_URI },
        "openai/ui": OpenAIUiToolMetadataSchema.parse({
          preferredModelDisplayMode: "fullscreen",
          entrypoints: [
            { type: "global", quickAction: newWorkflowShortcut },
            { type: "thread" },
          ],
        }),
      },
    },
    async () => ({
      content: [{ type: "text", text: "Opened Daggler." }],
      structuredContent: { kind: "workflow-workspace" },
      _meta: {
        githubAvailable: Boolean(auth),
        privateDraftsAvailable: Boolean(drafts),
      },
    }),
  );

  registerAppTool(
    server,
    "open_example_workflow",
    {
      title: "Open example workflow",
      description:
        "Open the workflow graph with a labeled example and static diagnostics. Useful for exploring Daggler without GitHub access.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        sourceKind: z.literal("example"),
        path: z.string(),
        source: z.string(),
        inspection: workflowInspectionSchema,
      }),
      annotations: readOnly,
      _meta: {
        ui: { resourceUri: WORKFLOW_RESOURCE_URI },
      },
    },
    async () => ({
      content: [
        {
          type: "text",
          text: "Opened an example GitHub Actions workflow with static diagnostics.",
        },
      ],
      structuredContent: {
        sourceKind: "example",
        path: ".github/workflows/ci.yml",
        source: WORKFLOW_EXAMPLE,
        inspection: inspectWorkflow(WORKFLOW_EXAMPLE),
      },
      ...(auth && {
        _meta: {
          githubAvailable: true,
          privateDraftsAvailable: Boolean(drafts),
        },
      }),
    }),
  );

  registerAppTool(
    server,
    "open_workflow_file",
    {
      title: "View workflow YAML",
      description:
        "Open the workflow viewer for a YAML file selected in the host.",
      inputSchema: OpenAIFileEntrypointInputSchema,
      annotations: readOnly,
      _meta: {
        ui: { resourceUri: WORKFLOW_RESOURCE_URI, visibility: ["app"] },
        "openai/ui": OpenAIUiToolMetadataSchema.parse({
          entrypoints: [{ type: "file", extensions: [".yaml", ".yml"] }],
        }),
      },
    },
    async () => ({
      content: [
        {
          type: "text",
          text: "Opened the workflow viewer for the selected file.",
        },
      ],
    }),
  );

  server.registerTool(
    "validate_workflow",
    {
      title: "Validate workflow YAML",
      description:
        "Inspect GitHub Actions workflow YAML provided in the request and return its graph and static diagnostics.",
      inputSchema: z.object({
        source: z
          .string()
          .max(MAX_WORKFLOW_SOURCE_LENGTH)
          .describe("GitHub Actions workflow YAML text"),
      }),
      outputSchema: workflowInspectionSchema,
      annotations: readOnly,
    },
    async ({ source }) => {
      const inspection = inspectWorkflow(source);
      const diagnosticCount = inspection.diagnostics.length;
      return {
        content: [
          {
            type: "text",
            text: `Static inspection result: ${inspection.kind}, ${diagnosticCount} diagnostic(s).`,
          },
        ],
        structuredContent: inspection,
      };
    },
  );

  if (auth) {
    const defaultRepository = registerRepositorySettings(server, {
      authorize: auth.githubSubscriptionGrant,
      get: auth.getRepositoryPreference,
      set: auth.setRepositoryPreference,
      resourceMetadataUrl: auth.resourceMetadataUrl,
    });
    const github = {
      authorize: async (authInfo) =>
        (await auth.githubIdentity(authInfo))?.accessToken,
      resourceMetadataUrl: auth.resourceMetadataUrl,
      workflowResourceUri: WORKFLOW_RESOURCE_URI,
      privateDrafts: Boolean(drafts),
      sandboxControls: async (authInfo, target, run) => {
        if (
          !runActions ||
          !authInfo?.clientId ||
          !authInfo.scopes.includes("ci:run")
        )
          return;
        const identity = await auth.githubRunIdentity(authInfo);
        if (identity) return runActions.controlsForRun(identity, target, run);
      },
      workflowDispatch: async (authInfo, origin, source) => {
        if (
          !runActions ||
          !authInfo?.clientId ||
          !authInfo.scopes.includes("ci:run")
        )
          return;
        const identity = await auth.githubRunIdentity(authInfo);
        if (identity)
          return runActions.controlsForWorkflow(identity, origin, source);
      },
      defaultRepository,
    } satisfies Parameters<typeof registerGitHubTools>[1];
    registerGitHubTools(server, github);
    registerGitHubNativeExtensions(server, {
      ...github,
      hostedPluginId: process.env.DAGGLER_OPENAI_PLUGIN_ID,
    });
    if (drafts)
      registerDraftTools(server, {
        authorize: async (authInfo) =>
          (await auth.githubIdentity(authInfo))?.userId,
        resourceMetadataUrl: auth.resourceMetadataUrl,
        workflowResourceUri: WORKFLOW_RESOURCE_URI,
        store: drafts,
        githubRunSource: async (authInfo, origin) => {
          const token = await github.authorize(authInfo);
          if (!token) return;
          const { path, source, run } = await new GitHubActions(
            token,
          ).getWorkflowSource(origin);
          if (run.id !== origin.runId || run.attempt !== origin.attempt) {
            throw new GitHubToolError(
              "GitHub did not return the selected run attempt.",
            );
          }
          return { path, source, headSha: run.headSha };
        },
        githubRepositorySource: async (authInfo, origin) => {
          const token = await github.authorize(authInfo);
          if (!token) return;
          return new GitHubActions(token).getRepositoryWorkflowSource(origin);
        },
      });
    if (runActions)
      registerSandboxRunTools(server, {
        actions: runActions,
        authorize: auth.githubRunIdentity,
        resourceMetadataUrl: auth.resourceMetadataUrl,
        workflowResourceUri: WORKFLOW_RESOURCE_URI,
      });
    if (publisher)
      registerSandboxPublishTools(server, {
        publisher,
        dispatchControls:
          runActions?.publishedDispatchControls.bind(runActions),
        authorize: auth.githubPublishGrant,
        resourceMetadataUrl: auth.resourceMetadataUrl,
        workflowResourceUri: WORKFLOW_RESOURCE_URI,
      });
  }

  return server;
}
