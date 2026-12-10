import { createHash, randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { inspectWorkflow, MAX_WORKFLOW_SOURCE_LENGTH } from "@daggler/workflow";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export const newWorkflowFileSchema = z.object({
  path: z
    .string()
    .max(255)
    .regex(/^\.github\/workflows\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.ya?ml$/),
  source: z.string().min(1).max(MAX_WORKFLOW_SOURCE_LENGTH),
});
export async function createWorkflowFile(
  root: string,
  input: z.infer<typeof newWorkflowFileSchema>,
) {
  const { path, source } = newWorkflowFileSchema.parse(input);
  if (!isAbsolute(root))
    throw new Error("Pair an absolute workspace path to create a workflow.");
  if (inspectWorkflow(source).kind !== "workflow")
    throw new Error("Choose a GitHub Actions workflow to create.");
  let directory = await realpath(root);
  if (!(await lstat(directory)).isDirectory())
    throw new Error("The paired workspace is unavailable.");
  for (const part of [".github", "workflows"]) {
    directory = join(directory, part);
    try {
      await mkdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (
      !(await lstat(directory)).isDirectory() ||
      (await realpath(directory)) !== directory
    )
      throw new Error(
        "The workflow directory must be inside the paired checkout.",
      );
  }
  const temporary = join(directory, ".daggler-" + randomUUID() + ".tmp");
  try {
    await writeFile(temporary, source, { flag: "wx", mode: 0o644 });
    // A hard link publishes the complete file atomically and fails if the requested name exists.
    await link(temporary, join(directory, path.split("/").at(-1)!));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(
        "That workflow already exists. Open the existing file or choose a new name.",
      );
    throw error;
  } finally {
    await unlink(temporary).catch(() => {});
  }
  return { path, sha256: createHash("sha256").update(source).digest("hex") };
}

export function registerCreateWorkflowFile(server: McpServer, root: string) {
  registerAppTool(
    server,
    "create_local_workflow_file",
    {
      title: "Create workflow file",
      description:
        "Save the reviewed YAML as a new file in the explicitly paired checkout.",
      inputSchema: newWorkflowFileSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (input) => {
      try {
        const receipt = await createWorkflowFile(root, input);
        return {
          content: [],
          structuredContent: receipt,
          _meta: { filePath: join(await realpath(root), receipt.path) },
        };
      } catch (error) {
        const message =
          error instanceof Error && !("code" in error)
            ? error.message
            : "Could not create the workflow in the paired checkout.";
        return { isError: true, content: [{ type: "text", text: message }] };
      }
    },
  );
}
