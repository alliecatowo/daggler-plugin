import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  inspectWorkflow,
  MAX_WORKFLOW_SOURCE_LENGTH,
  workflowYaml,
} from "@daggler/workflow";
import { z } from "zod";
import { newWorkflowFileSchema } from "./workflow-file.ts";

const fields = z.object({
  name: z.string().trim().min(1).max(100),
  filename: z
    .string()
    .max(100)
    .regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.ya?ml$/),
  event: z.enum(["workflow_dispatch", "pull_request", "push"]),
  command: z.string().trim().min(1).max(16384),
});
const defaultSource = workflowYaml("CI", "workflow_dispatch", [
  {
    type: "job.add",
    jobId: "test",
    name: "Test",
    runsOn: "ubuntu-latest",
    steps: [{ type: "run", run: "npm test" }],
  },
]);
export const newWorkflowShortcut = {
  title: "New workflow",
  icons: [
    {
      src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 5v14M5 12h14' stroke='currentColor' stroke-width='2' stroke-linecap='round'/%3E%3C/svg%3E",
      mimeType: "image/svg+xml",
    },
  ],
  target: { type: "tool", name: "open_workflow_builder", arguments: {} },
};
export function registerWorkflowBuilder(
  server: McpServer,
  resourceUri: string,
  privateDrafts: boolean,
  platform: "openai" | "claude" = "openai",
) {
  const isOpenAI = platform === "openai";
  registerAppTool(
    server,
    "open_workflow_builder",
    {
      title: "Create workflow",
      description:
        "Prepare an editable GitHub Actions workflow for review. For a specific workflow request, compose new YAML from the user's requirements and supply source and the desired .github/workflows path. Only send generated YAML or YAML the user explicitly provided. Without source, open the starter, or set form to true to collect starter details. When the user wants a locally runnable workflow, use a supported Ubuntu runner, inline commands, and optional actions/checkout with default settings or persist-credentials: false. The default local Docker image already includes Node.js. Preparing a workflow does not create a file or run it.",
      inputSchema: z.strictObject({
        form: z.boolean().optional(),
        path: newWorkflowFileSchema.shape.path
          .describe("Target .github/workflows filename for the new workflow.")
          .optional(),
        source: newWorkflowFileSchema.shape.source
          .refine(
            (value) => Buffer.byteLength(value) <= MAX_WORKFLOW_SOURCE_LENGTH,
            "Workflow YAML must fit within 256 KiB.",
          )
          .describe("New workflow YAML composed for the user's request.")
          .optional(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri },
        ...(isOpenAI && {
          "openai/ui": { preferredModelDisplayMode: "fullscreen" },
        }),
      },
    },
    async ({ form, path, source: generated }) => {
      const open = (
        source: string,
        path: string,
        view: "create" | "fields" | "source",
      ) => ({
        content: [
          {
            type: "text" as const,
            text:
              view === "create"
                ? "Opened the workflow builder."
                : "Prepared " + path + " for review.",
          },
        ],
        structuredContent: {
          sourceKind: "provided",
          path,
          view,
          newFile: view !== "create",
        },
        _meta: {
          privateDraftsAvailable: privateDrafts,
          workflowDocument: {
            sourceKind: "provided",
            path,
            source,
            view,
            newFile: view !== "create",
          },
        },
      });
      if (generated !== undefined || path !== undefined) {
        if (!path || generated === undefined || form)
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: "Provide both a workflow path and YAML source, or open the starter form.",
              },
            ],
          };
        if (inspectWorkflow(generated).kind !== "workflow")
          return {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: "Supply valid GitHub Actions YAML with jobs to open the review.",
              },
            ],
          };
        return open(generated, path, "source");
      }
      const builder = () =>
        open(defaultSource, ".github/workflows/ci.yml", "create");
      const elicitation = server.server.getClientCapabilities()?.elicitation;
      if (
        !form ||
        !elicitation ||
        (!Boolean(elicitation.form) && Boolean(elicitation.url))
      )
        return builder();
      let result;
      try {
        result = await server.server.elicitInput({
          mode: "form",
          message: "Create a GitHub Actions workflow",
          requestedSchema: {
            type: "object",
            properties: {
              name: {
                type: "string",
                title: "Workflow name",
                default: "CI",
                minLength: 1,
                maxLength: 100,
              },
              filename: {
                type: "string",
                title: "File in .github/workflows",
                description: "YAML filename such as ci.yml",
                default: "ci.yml",
                minLength: 5,
                maxLength: 100,
              },
              event: {
                type: "string",
                title: "Trigger",
                enum: ["workflow_dispatch", "pull_request", "push"],
                default: "workflow_dispatch",
              },
              command: {
                type: "string",
                title: "Test command",
                default: "npm test",
                minLength: 1,
                maxLength: 16384,
              },
            },
            required: ["name", "filename", "event", "command"],
          },
        });
      } catch {
        return builder();
      }
      if (result.action !== "accept")
        return {
          content: [{ type: "text", text: "Workflow creation cancelled." }],
          structuredContent: { kind: "workflow-builder-cancelled" },
        };
      const rawContent =
        result.content && typeof result.content === "object"
          ? { ...result.content }
          : {};
      if (typeof rawContent.filename === "string") {
        rawContent.filename = rawContent.filename
          .trim()
          .replace(/^\.github\/workflows\//, "");
      }
      const parsed = fields.safeParse(rawContent);
      if (!parsed.success) {
        const message = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "form"}: ${issue.message}`)
          .join("; ");
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `The workflow builder form contained invalid details (${message}).`,
            },
          ],
        };
      }
      const { name, filename, event, command } = parsed.data;
      const source = workflowYaml(name, event, [
        {
          type: "job.add",
          jobId: "test",
          name: "Test",
          runsOn: "ubuntu-latest",
          steps: [{ type: "run", run: command }],
        },
      ]);
      return open(source, ".github/workflows/" + filename, "fields");
    },
  );
}
