import { execFile } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  actionlintJobKeyRepair,
  MAX_WORKFLOW_SOURCE_LENGTH,
} from "@daggler/workflow";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { workflowSourceSchema } from "./crypto.ts";

const options = {
  timeout: 5_000,
  maxBuffer: 2 * 1024 * 1024,
  windowsHide: true,
};
const findings = z
  .array(
    z.object({
      kind: z.string(),
      message: z.string(),
      line: z.number().int().positive(),
      column: z.number().int().positive(),
    }),
  )
  .nullable();
const engineVersion = "1.7.12";
type Engine = { binary: string; version: string };
let cached: { until: number; result: Promise<Engine | undefined> } | undefined;
let running = 0;

function invoke(binary: string, args: string[], input: string, cwd: string) {
  return new Promise<{ code: number; stdout: string }>((resolve, reject) => {
    const child = execFile(
      binary,
      args,
      {
        ...options,
        cwd,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: cwd,
        },
      },
      (error, stdout) => {
        // Exit 1 carries structured lint findings. Operational failures have a different shape.
        if (error && (error.code !== 1 || error.killed))
          reject(new Error("actionlint could not complete this check."));
        else resolve({ code: error ? 1 : 0, stdout });
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

async function findEngine(): Promise<Engine | undefined> {
  const exe = process.platform === "win32" ? "actionlint.exe" : "actionlint";
  const installs =
    process.env.MISE_DATA_DIR ?? join(homedir(), ".local", "share", "mise");
  const binaries = process.env.DAGGLER_ACTIONLINT_BIN
    ? [process.env.DAGGLER_ACTIONLINT_BIN]
    : [
        ...(process.env.RENDER === "true"
          ? [fileURLToPath(new URL("./actionlint-bin", import.meta.url))]
          : []),
        exe,
        join(installs, "installs", "actionlint", engineVersion, exe),
      ];
  for (const binary of binaries) {
    try {
      const { code, stdout } = await invoke(binary, ["-version"], "", tmpdir());
      const version = stdout.trim().split(/\r?\n/)[0];
      if (code === 0 && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version))
        return { binary, version };
    } catch {
      /* Try the next installed binary. */
    }
  }
}

function actionlintEngine() {
  if (!cached || Date.now() >= cached.until)
    cached = { until: Date.now() + 30_000, result: findEngine() };
  return cached.result;
}

async function checkWithActionlint(source: string, revision: number) {
  if (Buffer.byteLength(source, "utf8") > MAX_WORKFLOW_SOURCE_LENGTH)
    throw new Error("Workflow exceeds the supported source size.");
  const engine = await actionlintEngine();
  if (!engine)
    throw new Error(
      "Install actionlint with mise install actionlint@1.7.12, then retry.",
    );
  if (running >= 4) throw new Error("actionlint is busy. Retry this check.");
  running++;
  let cwd: string | undefined;
  try {
    cwd = await mkdtemp(join(tmpdir(), "daggler-lint-"));
    const configFile = join(cwd, "actionlint.yaml");
    await writeFile(configFile, "{}\n", { mode: 0o600 });
    const { code, stdout } = await invoke(
      engine.binary,
      [
        "-no-color",
        "-config-file",
        configFile,
        "-shellcheck",
        "",
        "-pyflakes",
        "",
        "-format",
        "{{json .}}",
        "-",
      ],
      source,
      cwd,
    );
    const entries = findings.parse(JSON.parse(stdout)) ?? [];
    if ((code === 1) !== entries.length > 0)
      throw new Error("Unrecognized result.");
    return {
      revision,
      version: engine.version,
      diagnostics: entries.map((item) => {
        const diagnostic = {
          code: "actionlint/" + item.kind,
          severity: "error" as const,
          line: item.line,
          column: item.column,
          message: item.message,
        };
        const repair = actionlintJobKeyRepair(diagnostic);
        return { ...diagnostic, ...(repair && { repair }) };
      }),
    };
  } catch {
    throw new Error(
      "actionlint did not return a complete result. Retry this revision.",
    );
  } finally {
    running--;
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}

export async function workflowEnvironment(
  local: boolean,
  localRun: boolean,
  githubAvailable: boolean,
) {
  const engine = await actionlintEngine();
  return {
    transport: local ? "stdio" : "http",
    githubAvailable,
    actionlint: engine
      ? { available: true, version: engine.version }
      : { available: false },
    localRun,
  };
}

export function registerWorkflowEnvironment(
  server: McpServer,
  local: boolean,
  localRun: boolean,
  githubAvailable: boolean,
) {
  const annotations = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  registerAppTool(
    server,
    "get_workflow_environment",
    {
      title: "Check workflow tools",
      description: "Report the tools installed on this Daggler server.",
      inputSchema: z.object({}),
      annotations,
      _meta: { ui: { visibility: ["app"] } },
    },
    async () => ({
      content: [],
      structuredContent: await workflowEnvironment(
        local,
        localRun,
        githubAvailable,
      ),
    }),
  );
  server.registerTool(
    "lint_workflow_actionlint",
    {
      title: "Check workflow with actionlint",
      description:
        "Check this revision of GitHub Actions YAML with the installed actionlint engine. Returns source positions for the supplied text.",
      inputSchema: z.object({
        source: workflowSourceSchema,
        revision: z.number().int().nonnegative(),
      }),
      annotations,
    },
    async ({ source, revision }) => {
      try {
        const result = await checkWithActionlint(source, revision);
        return {
          content: [
            {
              type: "text",
              text: `actionlint ${result.version} · revision ${revision} · ${result.diagnostics.length} findings`,
            },
          ],
          structuredContent: result,
        };
      } catch (error) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text:
                !local && !(await actionlintEngine())
                  ? "Server actionlint is unavailable. Use the static workflow diagnostics or check the YAML with actionlint in a paired checkout."
                  : error instanceof Error
                    ? error.message
                    : "actionlint is unavailable.",
            },
          ],
        };
      }
    },
  );
}
