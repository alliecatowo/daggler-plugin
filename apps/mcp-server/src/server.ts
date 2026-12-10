import { readFile } from "node:fs/promises";
import {
  inspectWorkflow,
  MAX_WORKFLOW_SOURCE_LENGTH,
  WORKFLOW_EXAMPLE,
  type WorkflowInspection,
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
import type { DagglerAuth } from "./auth/index.ts";
import { registerDraftTools, type WorkflowDraftStore } from "./drafts/index.ts";
import { GitHubActions, GitHubToolError } from "./github/client.ts";
import { registerGitHubTools } from "./github/tools.ts";
import { registerGitHubNativeExtensions } from "./native/index.ts";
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

const inspectionSchema = z.object({
  kind: z.enum(["workflow", "invalid", "unsupported"]),
  evidence: z.literal("static"),
  name: z.string().nullable(),
  jobs: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      runsOn: z.string().nullable(),
      steps: z.array(
        z.object({
          name: z.string(),
          kind: z.enum(["run", "uses", "unknown"]),
        }),
      ),
    }),
  ),
  edges: z.array(z.object({ source: z.string(), target: z.string() })),
  diagnostics: z.array(
    z.object({
      code: z.string(),
      severity: z.enum(["error", "warning"]),
      message: z.string(),
      line: z.number().int().positive().optional(),
      column: z.number().int().positive().optional(),
    }),
  ),
}) satisfies z.ZodType<WorkflowInspection>;

export function createMcpServer({
  uiFile = defaultUi,
  auth,
  drafts,
  runActions,
}: {
  uiFile?: URL;
  auth?: DagglerAuth;
  drafts?: WorkflowDraftStore;
  runActions?: ReturnType<typeof createSandboxRunActions>;
} = {}) {
  const server = new McpServer(
    { name: "daggler", version: "0.1.0" },
    {
      instructions:
        "Daggler inspects GitHub Actions workflow definitions. Example data is a fixture. " +
        "Validation is static and provides no evidence of a GitHub run.",
    },
  );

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

      return {
        contents: [
          {
            uri: WORKFLOW_RESOURCE_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text,
            _meta: {
              "openai/ui": OpenAIUiResourceMetadataSchema.parse({
                availableDisplayModes: ["inline", "fullscreen"],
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
        inspection: inspectionSchema,
      }),
      annotations: readOnly,
      _meta: {
        ui: { resourceUri: WORKFLOW_RESOURCE_URI },
        "openai/ui": OpenAIUiToolMetadataSchema.parse({
          entrypoints: [{ type: "global" }, { type: "thread" }],
        }),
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
      ...(auth && { _meta: { githubAvailable: true } }),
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
      outputSchema: inspectionSchema,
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
    const github = {
      authorize: async (authInfo) =>
        (await auth.githubIdentity(authInfo))?.accessToken,
      resourceMetadataUrl: auth.resourceMetadataUrl,
      workflowResourceUri: WORKFLOW_RESOURCE_URI,
      privateDrafts: Boolean(drafts),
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
      });
    if (runActions)
      registerSandboxRunTools(server, {
        actions: runActions,
        authorize: auth.githubRunIdentity,
        resourceMetadataUrl: auth.resourceMetadataUrl,
        workflowResourceUri: WORKFLOW_RESOURCE_URI,
      });
  }

  return server;
}
