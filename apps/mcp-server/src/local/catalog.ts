import { execFile } from "node:child_process";
import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MAX_WORKFLOW_SOURCE_LENGTH } from "@daggler/workflow";
import { workflowBytes } from "./tools.ts";

const exec = promisify(execFile);
const pathSchema = z
  .string()
  .regex(/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/);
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

export function registerLocalCatalog(server: McpServer, workspace: string) {
  async function catalog(ref?: string) {
    if (!isAbsolute(workspace)) throw new Error();
    const root = await realpath(workspace);
    const git = async (...args: string[]) =>
      (
        await exec(
          "git",
          ["--no-optional-locks", "--no-replace-objects", ...args],
          {
            cwd: root,
            timeout: 4000,
            maxBuffer: MAX_WORKFLOW_SOURCE_LENGTH + 4096,
            encoding: "utf8",
          },
        )
      ).stdout;
    if ((await git("rev-parse", "--show-toplevel")).trim() !== root)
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
    if (ref && !branches.includes(ref)) throw new Error();
    const revision = (
      await git("rev-parse", "--verify", ref ?? "HEAD").catch(() => "")
    ).trim();
    if (ref && !/^[a-f0-9]{40,64}$/.test(revision)) throw new Error();
    let paths: string[];
    if (ref) {
      paths = (
        await git("ls-tree", "-r", "-z", revision, "--", ".github/workflows")
      )
        .split("\0")
        .filter((entry) => /^100(?:644|755) blob /.test(entry))
        .map((entry) => entry.split("\t")[1] ?? "");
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
    return {
      root,
      git,
      branch: branch || null,
      branches,
      revision,
      paths: paths.filter((path) => pathSchema.safeParse(path).success).sort(),
    };
  }
  server.registerTool(
    "list_local_workflows",
    {
      ...options,
      title: "Browse paired checkout",
      inputSchema: { ref: refSchema.optional() },
    },
    async ({ ref }) => {
      try {
        const { branch, branches, revision, paths } = await catalog(ref);
        return {
          content: [],
          structuredContent: { branch, branches, revision, paths },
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
      ...options,
      title: "Open workflow from paired checkout",
      inputSchema: { ref: refSchema.optional(), path: pathSchema },
    },
    async ({ ref, path }) => {
      try {
        const { root, git, revision, paths, branch } = await catalog(ref);
        if (!paths.includes(path)) throw new Error();
        if (!ref && !(await lstat(join(root, path))).isFile())
          throw new Error();
        const source = ref
          ? await git("cat-file", "blob", revision + ":" + path)
          : new TextDecoder("utf-8", { fatal: true }).decode(
              await workflowBytes(root, path),
            );
        if (Buffer.byteLength(source) > MAX_WORKFLOW_SOURCE_LENGTH)
          throw new Error();
        return {
          content: [],
          structuredContent: {
            sourceKind: "provided",
            path,
            localOrigin: { ref: ref ?? null, branch, revision },
          },
          _meta: { source, ...(!ref && { filePath: join(root, path) }) },
        };
      } catch {
        return unavailable();
      }
    },
  );
}
