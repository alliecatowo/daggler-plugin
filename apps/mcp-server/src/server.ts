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
import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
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
import { registerOpenWorkflowBuffer } from "./local/open-workflow-buffer.ts";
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
export const CLAUDE_WORKFLOW_RESOURCE_URI = "ui://daggler/claude/workflow.html";
const DRAFT_WORKSPACE_RESOURCE_URI = "ui://daggler/private-draft.html";
const CLAUDE_DRAFT_WORKSPACE_RESOURCE_URI =
  "ui://daggler/claude/private-draft.html";
const defaultOpenAIUi = new URL(
  "../../chatgpt-ui/dist/index.html",
  import.meta.url,
);
const defaultClaudeUi = new URL(
  "../../claude-ui/dist/index.html",
  import.meta.url,
);

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export function createMcpServer({
  platform = "openai",
  uiFile,
  versionHostedWidgets = false,
  reviewer,
  local = false,
  auth,
  drafts,
  runActions,
  publisher,
}: {
  platform?: "openai" | "claude";
  uiFile?: URL;
  versionHostedWidgets?: boolean;
  reviewer?: { session: string; resourceMetadataUrl: string };
  local?: boolean;
  auth?: DagglerAuth;
  drafts?: WorkflowDraftStore;
  runActions?: ReturnType<typeof createSandboxRunActions>;
  publisher?: SandboxPublisher;
} = {}) {
  const isClaude = platform === "claude";
  const resolvedUiFile =
    uiFile ?? (isClaude ? defaultClaudeUi : defaultOpenAIUi);
  const baseWorkflowUri = isClaude
    ? CLAUDE_WORKFLOW_RESOURCE_URI
    : WORKFLOW_RESOURCE_URI;
  const baseDraftUri = isClaude
    ? CLAUDE_DRAFT_WORKSPACE_RESOURCE_URI
    : DRAFT_WORKSPACE_RESOURCE_URI;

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
  const workflowResourceUri = widgetUri(baseWorkflowUri);
  const draftWorkspaceResourceUri = widgetUri(baseDraftUri);
  const githubAvailable = Boolean(auth || reviewer);

  const workspaceRoot = local ? process.env.DAGGLER_LOCAL_WORKSPACE : undefined;
  if (local) {
    registerOpenWorkflowBuffer(server);
  }
  if (workspaceRoot) {
    registerCreateWorkflowFile(server, workspaceRoot);
    const localFiles = registerLocalCatalog(server, workspaceRoot, {
      resourceUri: workflowResourceUri,
      platform,
    });
    registerLocalModelEdits(server, localFiles);
    registerLocalRunTools(server, {
      workspaceRoot,
      image: process.env.DAGGLER_ACT_IMAGE,
      resourceUri: workflowResourceUri,
    });
  }
  registerWorkflowBuilder(
    server,
    workflowResourceUri,
    Boolean(drafts),
    platform,
  );
  registerWorkflowEnvironment(
    server,
    local,
    Boolean(workspaceRoot),
    githubAvailable,
  );

  async function renderWidgetHtml(
    uri: string,
    preferredDisplayMode: "inline" | "fullscreen",
  ) {
    const text = await readFile(resolvedUiFile, "utf8").catch(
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
      githubAvailable,
    );
    const tag = `<meta name="daggler-environment" content="${escapeHtmlAttr(JSON.stringify(environment))}">`;
    const meta = isClaude
      ? {
          ui: {
            prefersBorder: false,
            csp: { connectDomains: [], resourceDomains: [] },
          },
        }
      : {
          "openai/ui": OpenAIUiResourceMetadataSchema.parse({
            availableDisplayModes:
              preferredDisplayMode === "inline"
                ? ["inline", "fullscreen", "pip"]
                : ["inline", "fullscreen"],
            preferredDisplayMode,
          }),
        };
    return {
      contents: [
        {
          uri,
          mimeType: RESOURCE_MIME_TYPE,
          text: text.replace("<head>", () => "<head>" + tag),
          _meta: meta,
        },
      ],
    };
  }

  function registerWidgetVersions(
    name: string,
    uri: string,
    mode: "inline" | "fullscreen",
  ) {
    registerAppResource(
      server,
      name,
      widgetUri(uri, widgetVersion),
      { description: "GitHub Actions workflow graph and static diagnostics" },
      () => renderWidgetHtml(widgetUri(uri, widgetVersion), mode),
    );
    if (widgetVersion > 1) {
      const prefix = uri.replace(/\.html$/, "");
      server.registerResource(
        `${name}-legacy`,
        new ResourceTemplate(`${prefix}-v{version}.html`, { list: undefined }),
        {
          mimeType: RESOURCE_MIME_TYPE,
          description: "Legacy versioned Daggler workflow view",
        },
        (resourceUrl, { version }) => {
          const parsed = Number(version);
          if (
            !Number.isInteger(parsed) ||
            parsed < 2 ||
            parsed >= widgetVersion
          ) {
            throw new McpError(
              ErrorCode.InvalidParams,
              "Unknown widget resource version.",
            );
          }
          return renderWidgetHtml(resourceUrl.href, mode);
        },
      );
      server.registerResource(
        `${name}-legacy-base`,
        new ResourceTemplate(uri, { list: undefined }),
        {
          mimeType: RESOURCE_MIME_TYPE,
          description: "Legacy Daggler workflow view",
        },
        () => renderWidgetHtml(uri, mode),
      );
    }
  }

  registerWidgetVersions("daggler-workflow", baseWorkflowUri, "inline");
  if (githubAvailable && drafts)
    registerWidgetVersions("daggler-private-draft", baseDraftUri, "fullscreen");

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
      githubAvailable,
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
        ...(!isClaude && {
          "openai/ui": OpenAIUiToolMetadataSchema.parse({
            preferredModelDisplayMode: "fullscreen",
            entrypoints: [
              { type: "global", quickAction: newWorkflowShortcut },
              { type: "thread" },
            ],
          }),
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

  if (!isClaude) {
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
  }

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
    const ownerId = `reviewer:${session}`;
    const authorize = async (info: AuthInfo | undefined) =>
      info?.extra?.reviewerSession === session &&
      info.scopes.includes("ci:read")
        ? ownerId
        : undefined;
    registerGitHubTools(server, {
      authorize,
      resourceMetadataUrl,
      workflowResourceUri,
      platform,
      privateDrafts: true,
      fetch: reviewerFetch,
    });
    registerDraftTools(server, {
      authorize,
      resourceMetadataUrl,
      workflowResourceUri,
      draftWorkspaceResourceUri,
      platform,
      store: drafts,
      githubRunSource: async (info, origin) =>
        (await authorize(info))
          ? new GitHubActions("fixture-only", {
              fetch: reviewerFetch,
            }).getWorkflowSource(origin)
          : undefined,
      githubRepositorySource: async (info, origin) =>
        (await authorize(info))
          ? new GitHubActions("fixture-only", {
              fetch: reviewerFetch,
            }).getRepositoryWorkflowSource(origin)
          : undefined,
    });
  } else if (auth) {
    const defaultRepository = !isClaude
      ? registerRepositorySettings(server, {
          authorize: auth.githubSubscriptionGrant,
          get: auth.getRepositoryPreference,
          set: auth.setRepositoryPreference,
          resourceMetadataUrl: auth.resourceMetadataUrl,
        })
      : undefined;
    const github = {
      authorize: async (authInfo) =>
        (await auth.githubIdentity(authInfo))?.accessToken,
      resourceMetadataUrl: auth.resourceMetadataUrl,
      workflowResourceUri,
      platform,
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
    if (!isClaude) {
      registerGitHubNativeExtensions(server, {
        ...github,
        hostedPluginId: process.env.DAGGLER_OPENAI_PLUGIN_ID || undefined,
      });
    }
    if (drafts)
      registerDraftTools(server, {
        authorize: async (authInfo) =>
          (await auth.githubIdentity(authInfo))?.userId,
        resourceMetadataUrl: auth.resourceMetadataUrl,
        workflowResourceUri,
        draftWorkspaceResourceUri,
        platform,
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
        authorizeGrant: auth.githubRunGrant,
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
