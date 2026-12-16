import { readFile } from "node:fs/promises";
import { workflowHomeToolName } from "@daggler/ci-contracts";
import {
  inspectWorkflow,
  MAX_WORKFLOW_SOURCE_LENGTH,
  workflowInspectionSchema,
} from "@daggler/workflow";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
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
import { registerLocalModelEdits } from "./local/model-edits.ts";
import { registerLocalRunTools } from "./local/tools.ts";
import {
  registerWorkflowEnvironment,
  workflowEnvironment,
} from "./actionlint.ts";
import type { DagglerAuth } from "./auth/index.ts";
import { registerDraftTools, type WorkflowDraftStore } from "./drafts/index.ts";
import { reviewerFetch } from "./reviewer.ts";
import { GitHubActions } from "./github/client.ts";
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
const DRAFT_WORKSPACE_RESOURCE_URI = "ui://daggler/private-draft.html";
const defaultUi = new URL("../../chatgpt-ui/dist/index.html", import.meta.url);

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export function createMcpServer({
  uiFile = defaultUi,
  versionHostedWidgets = false,
  reviewer,
  local = false,
  auth,
  drafts,
  runActions,
  publisher,
}: {
  uiFile?: URL;
  versionHostedWidgets?: boolean;
  reviewer?: { session: string; resourceMetadataUrl: string };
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
        "Daggler inspects GitHub Actions workflow definitions. " +
        "Validation is static and provides no evidence of a GitHub run.",
    },
  );

  // Hosts cache widget content by URI. Give new hosted artifacts a release
  // identity while keeping the old resource addresses available to prior chats.
  const widgetVersion = !local && versionHostedWidgets ? 15 : 1;
  const widgetUri = (uri: string, version = widgetVersion) =>
    version > 1 ? uri.replace(/\.html$/, `-v${version}.html`) : uri;
  const workflowResourceUri = widgetUri(WORKFLOW_RESOURCE_URI);
  const draftWorkspaceResourceUri = widgetUri(DRAFT_WORKSPACE_RESOURCE_URI);

  const workspaceRoot = local ? process.env.DAGGLER_LOCAL_WORKSPACE : undefined;
  if (workspaceRoot) {
    registerCreateWorkflowFile(server, workspaceRoot);
    const localFiles = registerLocalCatalog(server, workspaceRoot);
    registerLocalModelEdits(server, localFiles);
    registerLocalRunTools(server, {
      workspaceRoot,
      image: process.env.DAGGLER_ACT_IMAGE,
    });
  }
  registerWorkflowBuilder(server, workflowResourceUri, Boolean(drafts));
  registerWorkflowEnvironment(
    server,
    local,
    Boolean(workspaceRoot),
    Boolean(auth || reviewer),
  );

  function registerWorkflowView(
    name: string,
    uri: string,
    preferredDisplayMode: "inline" | "fullscreen",
  ) {
    registerAppResource(
      server,
      name,
      uri,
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
          Boolean(auth || reviewer),
        );
        const tag = `<meta name="daggler-environment" content='${JSON.stringify(environment)}'>`;
        return {
          contents: [
            {
              uri,
              mimeType: RESOURCE_MIME_TYPE,
              text: text.replace("<head>", "<head>" + tag),
              _meta: {
                "openai/ui": OpenAIUiResourceMetadataSchema.parse({
                  availableDisplayModes:
                    preferredDisplayMode === "inline"
                      ? ["inline", "fullscreen", "pip"]
                      : ["inline", "fullscreen"],
                  preferredDisplayMode,
                }),
              },
            },
          ],
        };
      },
    );
  }
  function registerWidgetVersions(
    name: string,
    uri: string,
    mode: "inline" | "fullscreen",
  ) {
    for (let version = widgetVersion; version >= 1; version--) {
      registerWorkflowView(
        version === widgetVersion ? name : `${name}-legacy-${version}`,
        widgetUri(uri, version),
        mode,
      );
    }
  }

  registerWidgetVersions("daggler-workflow", WORKFLOW_RESOURCE_URI, "inline");
  if ((auth || reviewer) && drafts)
    registerWidgetVersions(
      "daggler-private-draft",
      DRAFT_WORKSPACE_RESOURCE_URI,
      "fullscreen",
    );

  const workspaceHomeSchema = z.object({ kind: z.literal("workspace-home") });
  const openWorkspace = async () => ({
    content: [
      {
        type: "text" as const,
        text: "Opened the GitHub Actions workflow home screen.",
      },
    ],
    structuredContent: { kind: "workspace-home" },
    _meta: {
      githubAvailable: Boolean(auth || reviewer),
      privateDraftsAvailable: Boolean(drafts),
    },
  });

  registerAppTool(
    server,
    workflowHomeToolName,
    {
      title: "Open GitHub Actions workflow home",
      description:
        "Open Daggler’s GitHub Actions workflow home screen. Depending on the host and connection, you can browse repositories and runs, open local YAML, or start a new workflow.",
      inputSchema: z.object({}),
      outputSchema: workspaceHomeSchema,
      annotations: readOnly,
      _meta: {
        ui: { resourceUri: workflowResourceUri },
        "openai/ui": OpenAIUiToolMetadataSchema.parse({
          preferredModelDisplayMode: "fullscreen",
          entrypoints: [
            { type: "global", quickAction: newWorkflowShortcut },
            { type: "thread" },
          ],
        }),
      },
    },
    openWorkspace,
  );

  // Older installed catalogs can still invoke this name.
  registerAppTool(
    server,
    "open_example_workflow",
    {
      title: "Open Daggler",
      description: "Open the current Daggler workspace from an existing link.",
      inputSchema: z.object({}),
      outputSchema: workspaceHomeSchema,
      annotations: readOnly,
      _meta: {
        ui: { resourceUri: workflowResourceUri, visibility: ["app"] },
      },
    },
    openWorkspace,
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
        ui: { resourceUri: workflowResourceUri, visibility: ["app"] },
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

  registerAppTool(
    server,
    "validate_workflow",
    {
      title: "Validate workflow YAML",
      description:
        "Inspect GitHub Actions workflow YAML and return its graph, static errors, policy warnings, and action advisories.",
      inputSchema: z.object({
        source: z
          .string()
          .max(MAX_WORKFLOW_SOURCE_LENGTH)
          .describe("GitHub Actions workflow YAML text"),
      }),
      outputSchema: workflowInspectionSchema,
      annotations: readOnly,
      _meta: { ui: { resourceUri: workflowResourceUri } },
    },
    async ({ source }) => {
      const inspection = inspectWorkflow(source);
      const counts = { error: 0, warning: 0, info: 0 };
      for (const { severity } of inspection.diagnostics) counts[severity]++;
      return {
        content: [
          {
            type: "text",
            text: `Static inspection result: ${inspection.kind}. ${counts.error} errors, ${counts.warning} warnings, ${counts.info} informational findings.`,
          },
        ],
        structuredContent: inspection,
        _meta: {
          workflowDocument: { sourceKind: "provided", path: null, source },
        },
      };
    },
  );

  if (reviewer && drafts) {
    const { session, resourceMetadataUrl } = reviewer;
    const authorize = async (info: AuthInfo | undefined) =>
      info?.extra?.reviewerSession === session &&
      info.scopes.includes("ci:read")
        ? "fixture-only"
        : undefined;
    registerGitHubTools(server, {
      authorize,
      resourceMetadataUrl,
      workflowResourceUri,
      privateDrafts: true,
      fetch: reviewerFetch,
    });
    registerDraftTools(server, {
      authorize,
      resourceMetadataUrl,
      workflowResourceUri,
      draftWorkspaceResourceUri,
      store: drafts,
      githubRunSource: async (info, origin) =>
        (await authorize(info))
          ? new GitHubActions("fixture-only", {
              fetch: reviewerFetch,
            }).getWorkflowSource(origin)
          : undefined,
    });
  } else if (auth) {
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
      workflowResourceUri,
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
        workflowResourceUri,
        draftWorkspaceResourceUri,
        store: drafts,
        githubRunSource: async (authInfo, origin) => {
          const token = await github.authorize(authInfo);
          if (!token) return;
          return new GitHubActions(token).getWorkflowSource(origin);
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
        workflowResourceUri,
      });
    if (publisher)
      registerSandboxPublishTools(server, {
        publisher,
        dispatchControls:
          runActions?.publishedDispatchControls.bind(runActions),
        authorize: auth.githubPublishGrant,
        resourceMetadataUrl: auth.resourceMetadataUrl,
        workflowResourceUri,
      });
  }

  return server;
}
