import { createHash, randomUUID } from "node:crypto";
import {
  link,
  lstat,
  mkdir,
  open,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { inspectWorkflow, MAX_WORKFLOW_SOURCE_LENGTH } from "@daggler/workflow";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { workflowSourceSchema } from "./crypto.ts";
import { pinCheckout } from "./local/files.ts";

export const newWorkflowFileSchema = z.object({
  path: z
    .string()
    .max(255)
    .regex(/^\.github\/workflows\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.ya?ml$/),
  source: workflowSourceSchema.refine(
    (source) => source.length > 0,
    "Workflow YAML cannot be empty.",
  ),
});

export async function createWorkflowFile(
  root: string,
  input: z.infer<typeof newWorkflowFileSchema>,
): Promise<{ path: string; sha256: string; filePath: string }> {
  const { path, source } = newWorkflowFileSchema.parse(input);
  if (!isAbsolute(root))
    throw new Error("Pair an absolute workspace path to create a workflow.");
  if (Buffer.byteLength(source, "utf8") > MAX_WORKFLOW_SOURCE_LENGTH)
    throw new Error("Use UTF-8 workflow text under 256 KiB.");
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
  const filePath = join(directory, path.split("/").at(-1)!);
  const temporary = join(directory, ".daggler-" + randomUUID() + ".tmp");
  try {
    const handle = await open(temporary, "wx", 0o644);
    try {
      await handle.writeFile(source, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      // A hard link publishes the complete file atomically and fails if the requested name exists.
      await link(temporary, filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "ENOTSUP") {
        // Fallback for filesystems without hard-link support (e.g. some FUSE/SMB mounts).
        await writeFile(filePath, source, { flag: "wx", mode: 0o644 });
      } else {
        throw error;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error(
        "That workflow already exists. Open the existing file or choose a new name.",
      );
    throw error;
  } finally {
    await unlink(temporary).catch(() => {});
  }
  return {
    path,
    sha256: createHash("sha256").update(source).digest("hex"),
    filePath,
  };
}

export function registerCreateWorkflowFile(server: McpServer, root: string) {
  const checkoutRoot = pinCheckout(root);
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
        const pinnedRoot = checkoutRoot();
        const { path, sha256, filePath } = await createWorkflowFile(
          pinnedRoot,
          input,
        );
        return {
          content: [],
          structuredContent: { path, sha256 },
          _meta: { filePath },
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
