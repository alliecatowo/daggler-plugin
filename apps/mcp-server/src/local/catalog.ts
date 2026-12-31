import { execFile } from "node:child_process";
import { readdir, realpath } from "node:fs/promises";
import {
  basename,
  delimiter,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { promisify } from "node:util";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getResourcePath } from "@openai/mcp-extensions";
import { z } from "zod";
import { MAX_WORKFLOW_SOURCE_LENGTH } from "@daggler/workflow";
import { workflowSourceSchema } from "../crypto.ts";
import {
  createLocalWorkflowFiles,
  localWorkflowEtag,
  localWorkflowPath,
} from "./files.ts";

const exec = promisify(execFile);
const refSchema = z
  .string()
  .regex(/^refs\/(?:heads|remotes\/origin)\/[A-Za-z0-9_./-]+$/)
  .max(300);
const options = {
  annotations: { readOnlyHint: true },
  _meta: {
    ui: {
      resourceUri: "ui://daggler/workflow.html",
      visibility: ["app"] as ["app"],
    },
  },
};
const unavailable = () => ({
  isError: true,
  content: [
    {
      type: "text" as const,
      text: "The paired checkout could not open this workflow or branch. Refresh the selection.",
    },
  ],
});

function cleanGitEnv(): NodeJS.ProcessEnv {
  return {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    PATH: (process.env.PATH ?? "/usr/bin:/bin")
      .split(delimiter)
      .filter(isAbsolute)
      .join(delimiter),
    ...(process.env.HOME && { HOME: process.env.HOME }),
  };
}

export function registerLocalCatalog(
  server: McpServer,
  workspace: string,
  {
    resourceUri = "ui://daggler/workflow.html",
    platform = "openai",
  }: { resourceUri?: string; platform?: "openai" | "claude" } = {},
) {
  const files = createLocalWorkflowFiles(workspace);
  const toolOptions = {
    annotations: { readOnlyHint: true },
    _meta: {
      ui: {
        resourceUri,
        visibility: ["app"] as ["app"],
      },
    },
  };
  async function catalog(ref?: string) {
    const root = files.checkoutRoot();
    const git = async (...args: string[]) => {
      files.checkoutRoot();
      const { stdout } = await exec(
        "git",
        ["--no-optional-locks", "--no-replace-objects", ...args],
        {
          cwd: root,
          env: cleanGitEnv(),
          timeout: 4000,
          maxBuffer: MAX_WORKFLOW_SOURCE_LENGTH + 4096,
          encoding: "utf8",
        },
      );
      files.checkoutRoot();
      return stdout;
    };
    if (resolve((await git("rev-parse", "--show-toplevel")).trim()) !== root)
      throw new Error();
    const branch = (
      await git("symbolic-ref", "--quiet", "--short", "HEAD").catch(() => "")
    ).trim();
    const branches = (
      await git(
        "for-each-ref",
        "--count=200",
        "--format=%(refname)",
        "refs/heads",
        "refs/remotes/origin",
      )
    )
      .trim()
      .split("\n")
      .filter(
        (value) =>
          refSchema.safeParse(value).success && !value.endsWith("/HEAD"),
      );
    if (ref) {
      const verified = await git("show-ref", "--verify", "--quiet", ref)
        .then(() => true)
        .catch(() => false);
      if (!verified) throw new Error();
    }
    const revision = (
      await git("rev-parse", "--verify", ref ?? "HEAD").catch(() => "")
    ).trim();
    if (ref && !/^[a-f0-9]{40,64}$/.test(revision)) throw new Error();
    let paths: string[];
    if (ref) {
      paths = (
        await git("ls-tree", "-z", revision + ":.github/workflows").catch(
          () => "",
        )
      )
        .split("\0")
        .filter((entry) => /^100(?:644|755) blob /.test(entry))
        .map((entry) => ".github/workflows/" + (entry.split("\t")[1] ?? ""));
    } else {
      const directory = join(root, ".github/workflows");
      const resolved = await realpath(directory).catch(() => undefined);
      if (resolved && resolved !== directory) throw new Error();
      paths = resolved
        ? (await readdir(directory, { withFileTypes: true }))
            .filter((entry) => entry.isFile())
            .map((entry) => ".github/workflows/" + entry.name)
        : [];
    }
    files.checkoutRoot();
    return {
      git,
      root,
      branch: branch || null,
      branches,
      revision,
      paths: paths
        .filter((path) => localWorkflowPath.safeParse(path).success)
        .sort(),
    };
  }
  server.registerTool(
    "list_local_workflows",
    {
      ...toolOptions,
      title: "Browse paired checkout",
      inputSchema: { ref: refSchema.optional() },
    },
    async ({ ref }) => {
      try {
        const { git, root, branch, branches, revision, paths } =
          await catalog(ref);
        const remote = (
          await git("config", "--local", "--get", "remote.origin.url").catch(
            () => "",
          )
        ).trim();
        const github =
          /^(?:https:\/\/(?:[^/@\s]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\da-z-]+)\/([\w.-]+)\/?$/i.exec(
            remote,
          );
        const repository = github
          ? `${github[1]}/${github[2].replace(/\.git$/i, "")}`
          : basename(root);
        return {
          content: [],
          structuredContent: { repository, branch, branches, revision, paths },
        };
      } catch {
        return unavailable();
      }
    },
  );
  registerAppTool(
    server,
    "open_local_workflow",
    {
      ...toolOptions,
      title: "Open workflow from paired checkout",
      description:
        "When the user asks to open a workflow path in Daggler, open that exact YAML file under .github/workflows in the user-approved paired workspace. Omit ref to open the live working file, or provide a Git ref to inspect a read-only snapshot.",
      _meta: { ui: { ...toolOptions._meta.ui, visibility: ["app", "model"] } },
      inputSchema: { ref: refSchema.optional(), path: localWorkflowPath },
      outputSchema: {
        sourceKind: z.literal("provided"),
        path: localWorkflowPath,
        localOrigin: z.object({
          ref: z.string().nullable(),
          branch: z.string().nullable(),
          revision: z.string(),
        }),
      },
    },
    async ({ ref, path }) => {
      try {
        const { git, revision, paths, branch } = await catalog(ref);
        if (!paths.includes(path)) throw new Error();
        const snapshot = ref ? undefined : await files.read(path);
        const source =
          snapshot?.source ??
          (await git("cat-file", "blob", revision + ":" + path));
        if (Buffer.byteLength(source) > MAX_WORKFLOW_SOURCE_LENGTH)
          throw new Error();
        return {
          content: [
            {
              type: "text" as const,
              text: ref
                ? `Opened ${path} at ${ref}.`
                : `Opened ${path} from the paired checkout.`,
            },
          ],
          structuredContent: {
            sourceKind: "provided" as const,
            path,
            localOrigin: { ref: ref ?? null, branch, revision },
          },
          _meta: {
            source,
            ...(snapshot && {
              filePath: snapshot.file,
              fileVersion: snapshot.fileVersion,
            }),
          },
        };
      } catch {
        return unavailable();
      }
    },
  );

  if (platform === "openai") {
    registerAppTool(
      server,
      "get_open_workflow_path",
      {
        ...toolOptions,
        title: "Locate the host-selected workflow in the paired checkout",
        inputSchema: z.strictObject({}),
      },
      async (_, { _meta }) => {
        const opened = getResourcePath(_meta);
        if (opened && isAbsolute(opened)) {
          try {
            const root = files.checkoutRoot();
            for (const base of new Set([root, workspace])) {
              const path = relative(base, opened).split(sep).join("/");
              if (!localWorkflowPath.safeParse(path).success) continue;
              const canonical = join(root, path);
              if ((await realpath(opened)) === canonical) {
                await files.read(path);
                return { content: [], structuredContent: { path } };
              }
            }
          } catch {
            // The native resource can still be viewed without a paired workspace path.
          }
        }
        return { content: [], structuredContent: {} };
      },
    );
  }

  registerAppTool(
    server,
    "read_local_workflow",
    {
      ...toolOptions,
      title: "Read the current paired workflow",
      inputSchema: z.strictObject({ path: localWorkflowPath }),
    },
    async ({ path }) => {
      try {
        const { source, fileVersion } = await files.read(path);
        return {
          content: [],
          structuredContent: { path },
          _meta: { source, fileVersion },
        };
      } catch {
        return unavailable();
      }
    },
  );

  registerAppTool(
    server,
    "save_local_workflow",
    {
      ...toolOptions,
      title: "Overwrite the paired workflow at its reviewed file version",
      description:
        "Replace the existing local workflow with the reviewed YAML. A newer file version requires a fresh review.",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
      inputSchema: z.strictObject({
        path: localWorkflowPath,
        ifMatch: localWorkflowEtag,
        source: workflowSourceSchema,
      }),
    },
    async ({ path, ifMatch, source }) => {
      try {
        const { outcome, snapshot } = await files.save(path, ifMatch, source);
        return {
          content: [],
          structuredContent: { outcome, path },
          _meta: { source: snapshot.source, fileVersion: snapshot.fileVersion },
        };
      } catch {
        return unavailable();
      }
    },
  );
  return files;
}
