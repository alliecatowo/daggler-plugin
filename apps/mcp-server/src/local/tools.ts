import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { MAX_WORKFLOW_SOURCE_LENGTH } from "@daggler/workflow";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createLocalWorkflowFiles, localWorkflowPath } from "./files.ts";
import { formatActLog, parseActLog, type LocalRunLog } from "./logs.ts";
import { maxCommandOutput, runCommand } from "./process.ts";
import { LocalRunError, localWorkflow } from "./workflow.ts";

const defaultImage = "node:24-bookworm-slim";
const approvalMs = 5 * 60_000;
const runtimeMs = 120_000;
const maxArchiveBytes = 128 * 1024 * 1024;
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const sign = () => randomBytes(32).toString("base64url");
const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

function resolveDockerHost(): string {
  const configured = process.env.DAGGLER_DOCKER_HOST ?? process.env.DOCKER_HOST;
  if (configured) {
    if (configured.startsWith("unix://") || configured.startsWith("npipe://")) {
      return configured;
    }
    throw new LocalRunError(
      "Only local unix:// or npipe:// Docker sockets are allowed for local runs.",
    );
  }
  const home = homedir();
  const candidates = [
    join(home, ".docker/run/docker.sock"),
    join(home, ".colima/default/docker.sock"),
    join(home, ".orbstack/run/docker.sock"),
    ...(process.env.XDG_RUNTIME_DIR
      ? [join(process.env.XDG_RUNTIME_DIR, "docker.sock")]
      : []),
    "/var/run/docker.sock",
  ];
  for (const path of candidates) {
    if (existsSync(path)) return `unix://${path}`;
  }
  return "unix:///var/run/docker.sock";
}

type RunTarget = ReturnType<typeof localWorkflow> & {
  path: string;
  mode: "draft" | "file";
  workspace: string;
  revision: string;
  sha256: string;
  image: string;
  imageId: string;
  timeoutMs: number;
};

type Approval = {
  token: string;
  expiresAt: number;
  target: RunTarget;
  draftBytes?: Buffer;
};
type Status =
  | "starting"
  | "running"
  | "passed"
  | "failed"
  | "cancelled"
  | "timed-out"
  | "no-jobs";
type Run = {
  handle: string;
  target: RunTarget;
  status: Status;
  logs: LocalRunLog[];
  logBytes: number;
  truncated: boolean;
  controller: AbortController;
};

const pairing = {
  _meta: {
    ui: {
      resourceUri: "ui://daggler/workflow.html",
      visibility: ["app"] as ["app"],
    },
  },
};

function failure(error: unknown): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text:
          error instanceof LocalRunError
            ? error.message
            : "The paired workspace or local tooling could not be accessed.",
      },
    ],
  };
}

function guarded<T>(
  handler: (input: T) => Promise<CallToolResult> | CallToolResult,
) {
  return async (input: T): Promise<CallToolResult> => {
    try {
      return await handler(input);
    } catch (error) {
      return failure(error);
    }
  };
}

async function archiveRevision(
  root: string,
  revision: string,
  archivePath: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    if (signal.aborted) {
      resolvePromise();
      return;
    }
    const child = spawn(
      "git",
      [
        "--no-optional-locks",
        "--no-replace-objects",
        "archive",
        "--format=tar",
        revision,
      ],
      { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    const out = createWriteStream(archivePath, { mode: 0o600 });
    let total = 0;
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      out.destroy();
      if (err) rejectPromise(err);
      else resolvePromise();
    };
    const onAbort = () => {
      child.kill("SIGKILL");
      finish();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(
        new LocalRunError(
          "The selected Git revision could not be copied within the local run limits.",
        ),
      );
    }, 20_000);
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxArchiveBytes) {
        child.kill("SIGKILL");
        finish(
          new LocalRunError(
            "The selected Git revision exceeds the 128 MiB archive limit.",
          ),
        );
        return;
      }
      if (!out.write(chunk)) {
        child.stdout.pause();
        out.once("drain", () => child.stdout.resume());
      }
    });
    child.stderr.resume();
    child.on("error", () =>
      finish(
        new LocalRunError(
          "The selected Git revision could not be copied within the local run limits.",
        ),
      ),
    );
    out.on("error", () => {
      child.kill("SIGKILL");
      finish(
        new LocalRunError(
          "The selected Git revision could not be written for local execution.",
        ),
      );
    });
    child.on("close", (code) => {
      if (settled) return;
      if (code !== 0) {
        finish(
          new LocalRunError(
            "The selected Git revision could not be copied within the local run limits.",
          ),
        );
        return;
      }
      out.end(() => finish());
    });
  });
}

async function readLocalWorkflowBytes(root: string, path: string) {
  try {
    const files = createLocalWorkflowFiles(root);
    const snapshot = await files.read(path);
    return Buffer.from(snapshot.source, "utf8");
  } catch (error) {
    throw new LocalRunError(
      error instanceof Error && error.message.includes("256 KiB")
        ? "Use a workflow file under 256 KiB."
        : "Use a regular workflow file in the paired checkout.",
    );
  }
}

function running(run: Run | undefined) {
  return run?.status === "starting" || run?.status === "running";
}

function logSize(log: LocalRunLog) {
  return Buffer.byteLength(formatActLog(log)) + 1;
}

function appendLog(run: Run, log: LocalRunLog) {
  let size = logSize(log);
  if (size > maxCommandOutput) {
    run.truncated = true;
    const raw = Buffer.from(formatActLog(log), "utf8");
    const keep = Math.max(0, maxCommandOutput - 16);
    let offset = Math.max(0, raw.byteLength - keep);
    while (offset < raw.byteLength && (raw[offset]! & 0xc0) === 0x80) {
      offset++;
    }
    log = {
      level: log.level,
      text: "… " + raw.subarray(offset).toString("utf8"),
    };
    size = logSize(log);
  }
  run.logs.push(log);
  run.logBytes += size;
  while (run.logBytes > maxCommandOutput) {
    run.logBytes -= logSize(run.logs.shift()!);
    run.truncated = true;
  }
}

function runResult(run: Run): CallToolResult {
  return {
    content: [{ type: "text", text: `Local Docker run: ${run.status}.` }],
    structuredContent: {
      kind: "local-run",
      evidence: "local-act",
      status: run.status,
      output: run.logs.map(formatActLog).join("\n"),
      logs: [...run.logs],
      truncated: run.truncated,
    },
    _meta: {
      runHandle: run.handle,
      source: {
        path: run.target.path,
        mode: run.target.mode,
        revision: run.target.revision,
        sha256: run.target.sha256,
      },
    },
  };
}

export function registerLocalRunTools(
  server: McpServer,
  {
    workspaceRoot,
    image = defaultImage,
    resourceUri = "ui://daggler/workflow.html",
  }: { workspaceRoot: string; image?: string; resourceUri?: string },
) {
  const pairingMeta = {
    _meta: {
      ui: {
        resourceUri,
        visibility: ["app"] as ["app"],
      },
    },
  };
  let approval: Approval | undefined;
  let currentRun: Run | undefined;
  let previousRun: Run | undefined;
  let preparing = false;

  function environment(home: string): NodeJS.ProcessEnv {
    return {
      HOME: home,
      XDG_CACHE_HOME: join(home, "cache"),
      XDG_CONFIG_HOME: join(home, "config"),
      DOCKER_CONFIG: join(home, "docker"),
      DOCKER_HOST: resolveDockerHost(),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      PATH: (process.env.PATH ?? "/usr/bin:/bin")
        .split(delimiter)
        .filter(isAbsolute)
        .join(delimiter),
    };
  }

  async function revision(root: string, env: NodeJS.ProcessEnv) {
    const command = (args: string[]) =>
      runCommand("git", args, {
        cwd: root,
        env,
        timeoutMs: 5000,
      });
    const directory = await command(["rev-parse", "--show-toplevel"]);
    if (directory.code !== 0 || resolve(directory.output.trim()) !== root)
      throw new LocalRunError(
        "Pair the root of a Git checkout to use local runs.",
      );
    const head = await command(["rev-parse", "--verify", "HEAD^{commit}"]);
    const commit = head.output.trim();
    if (head.code !== 0 || !/^[a-f0-9]{40,64}$/.test(commit))
      throw new LocalRunError(
        "Commit the supporting files in the paired checkout before running.",
      );
    return commit;
  }

  async function runnerImage(cwd: string, env: NodeJS.ProcessEnv) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_./:@-]{0,255}$/.test(image))
      throw new LocalRunError("Configure a valid trusted local Docker image.");
    const version = await runCommand("act", ["--version"], {
      cwd,
      env,
      timeoutMs: 5000,
    }).catch(() => undefined);
    if (
      version?.code !== 0 ||
      !/^act version 0\.2\.(?:99|[1-9]\d{2,})\s*$/.test(version.output)
    )
      throw new LocalRunError(
        "Install act 0.2.99 or a newer 0.2 release on the paired server's PATH.",
      );
    const result = await runCommand(
      "docker",
      ["image", "inspect", "--format", "{{.Id}}", "--", image],
      { cwd, env, timeoutMs: 5000 },
    ).catch(() => undefined);
    const imageId = result?.output.trim();
    if (
      result?.code !== 0 ||
      !imageId ||
      !/^sha256:[a-f0-9]{64}$/.test(imageId)
    )
      throw new LocalRunError(
        `Start local Docker and make the configured image (${image}) available on this machine.`,
      );
    return imageId;
  }

  async function execute(run: Run, draftBytes?: Buffer) {
    const { target, controller } = run;
    const signal = controller.signal;
    let temporary: string | undefined;
    try {
      temporary = await mkdtemp(join(await realpath(tmpdir()), "daggler-act-"));
      const env = environment(temporary);
      const source =
        draftBytes ??
        (await readLocalWorkflowBytes(target.workspace, target.path));
      if (
        digest(source) !== target.sha256 ||
        (await revision(target.workspace, env)) !== target.revision
      )
        throw new LocalRunError(
          "The workflow or checkout revision changed after review. Review the updated workflow.",
        );
      if ((await runnerImage(temporary, env)) !== target.imageId)
        throw new LocalRunError(
          "The configured Docker image changed after review. Prepare a fresh review.",
        );
      if (signal.aborted) return;

      const checkout = join(temporary, "checkout");
      const workflow = join(temporary, "workflow.yml");
      const archive = join(temporary, "checkout.tar");
      const empty = join(temporary, "empty");
      await mkdir(checkout);
      await writeFile(workflow, source);
      await writeFile(empty, "");
      await archiveRevision(
        target.workspace,
        target.revision,
        archive,
        env,
        signal,
      );
      if (signal.aborted) return;
      const extracted = await runCommand(
        "tar",
        ["-xf", archive, "-C", checkout],
        {
          cwd: temporary,
          env,
          signal,
          timeoutMs: 20_000,
        },
      );
      await rm(archive, { force: true }).catch(() => {});
      if (signal.aborted) return;
      if (extracted.code !== 0)
        throw new LocalRunError(
          "The archive of the selected Git revision could not be extracted.",
        );
      // The inspected workflow is passed separately. act reads its project config
      // from the working directory, so discard any archived .actrc first.
      await rm(join(checkout, ".actrc"), { force: true, recursive: true });
      await chmod(checkout, 0o700);
      const archivedWorkflow = join(checkout, target.path);
      const workflowDirectory = dirname(archivedWorkflow);
      for (const directory of [dirname(workflowDirectory), workflowDirectory]) {
        await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
        if ((await realpath(directory)) !== directory)
          throw new LocalRunError(
            "The Git revision contains a linked workflow directory.",
          );
      }
      await rm(archivedWorkflow, { force: true });
      await writeFile(archivedWorkflow, source, { flag: "wx" });

      run.status = "running";
      let completedJob = false;
      const runLabel = `daggler.run=${run.handle}`;
      const stopContainers = () => {
        void runCommand(
          "docker",
          ["ps", "-q", "--filter", `label=${runLabel}`],
          { cwd: temporary!, env, timeoutMs: 4000 },
        )
          .then((res) => {
            const ids = res.output
              .split(/\s+/)
              .filter((id) => /^[a-f0-9]{12,64}$/.test(id));
            if (ids.length === 0) return;
            return runCommand("docker", ["rm", "-f", ...ids], {
              cwd: temporary!,
              env,
              timeoutMs: 5000,
            });
          })
          .catch(() => {});
      };
      const result = await runCommand(
        "act",
        [
          target.event,
          "--directory",
          checkout,
          "--workflows",
          workflow,
          "--env-file",
          empty,
          "--secret-file",
          empty,
          "--var-file",
          empty,
          "--input-file",
          empty,
          "--action-cache-path",
          join(temporary, "actions"),
          "--no-cache-server",
          "--container-daemon-socket",
          "-",
          "--container-options-policy",
          "restrict",
          "--container-options",
          `--label ${runLabel}`,
          "--network",
          "none",
          "--concurrent-jobs",
          "1",
          "--pull=false",
          "--rebuild=false",
          "--rm",
          "--json",
          ...target.labels.flatMap((label) => [
            "--platform",
            `${label}=${target.imageId}`,
          ]),
        ],
        {
          cwd: temporary,
          env,
          signal,
          timeoutMs: runtimeMs,
          onForceKill: stopContainers,
          onLine: (line, clipped) => {
            if (clipped) {
              appendLog(run, {
                level: "info",
                text: "An act output line exceeded the retained limit.",
              });
              run.truncated = true;
              return;
            }
            const { log, completedJob: finished } = parseActLog(line);
            completedJob ||= finished;
            appendLog(run, log);
          },
        },
      );
      if (!signal.aborted)
        run.status = result.timedOut
          ? "timed-out"
          : result.code === 0
            ? completedJob
              ? "passed"
              : "no-jobs"
            : "failed";
    } catch (error) {
      if (!signal.aborted) {
        run.status = "failed";
        appendLog(run, {
          level: "error",
          text:
            error instanceof LocalRunError
              ? error.message
              : "The local runner could not complete the request.",
        });
      }
    } finally {
      if (temporary)
        await rm(temporary, { force: true, recursive: true }).catch(() => {});
      if (signal.aborted) run.status = "cancelled";
    }
  }

  registerAppTool(
    server,
    "prepare_local_run",
    {
      ...pairingMeta,
      title: "Review local workflow execution",
      inputSchema: {
        path: localWorkflowPath,
        source: z.string().max(MAX_WORKFLOW_SOURCE_LENGTH),
        draft: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ path, source, draft = false }) => {
      if (preparing || running(currentRun))
        throw new LocalRunError(
          "A local workflow is already being reviewed or run.",
        );
      preparing = true;
      approval = undefined;
      let home: string | undefined;
      try {
        if (!isAbsolute(workspaceRoot))
          throw new LocalRunError(
            "DAGGLER_LOCAL_WORKSPACE must be an absolute path.",
          );
        const workspace = await realpath(workspaceRoot);
        const displayed = Buffer.from(source);
        if (displayed.byteLength > MAX_WORKFLOW_SOURCE_LENGTH)
          throw new LocalRunError("Use a workflow file under 256 KiB.");
        const bytes = draft
          ? displayed
          : await readLocalWorkflowBytes(workspace, path);
        if (!bytes.equals(displayed))
          throw new LocalRunError(
            "The displayed workflow differs from the paired checkout. Open the matching local file to review execution.",
          );
        const workflow = localWorkflow(source);
        home = await mkdtemp(join(tmpdir(), "daggler-act-review-"));
        const env = environment(home);
        const target: RunTarget = {
          ...workflow,
          path,
          mode: draft ? "draft" : "file",
          workspace,
          revision: await revision(workspace, env),
          sha256: digest(bytes),
          image,
          imageId: await runnerImage(home, env),
          timeoutMs: runtimeMs,
        };
        approval = {
          target,
          token: sign(),
          expiresAt: Date.now() + approvalMs,
          ...(draft && { draftBytes: bytes }),
        };
        return {
          content: [
            { type: "text", text: "The local workflow is ready for review." },
          ],
          structuredContent: { kind: "local-run-review" },
          _meta: {
            approvalToken: approval.token,
            expiresAt: approval.expiresAt,
            target,
          },
        };
      } finally {
        if (home)
          await rm(home, { force: true, recursive: true }).catch(() => {});
        preparing = false;
      }
    }),
  );

  registerAppTool(
    server,
    "execute_local_run",
    {
      ...pairingMeta,
      title: "Run reviewed workflow locally",
      inputSchema: { approvalToken: tokenSchema },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    guarded(({ approvalToken }) => {
      if (
        !approval ||
        approval.token !== approvalToken ||
        approval.expiresAt <= Date.now()
      )
        throw new LocalRunError(
          "This local run approval expired or was already used. Prepare a fresh review.",
        );
      if (running(currentRun))
        throw new LocalRunError("A local workflow is already running.");
      const run: Run = {
        handle: sign(),
        target: approval.target,
        status: "starting",
        logs: [],
        logBytes: 0,
        truncated: false,
        controller: new AbortController(),
      };
      const { draftBytes } = approval;
      approval = undefined;
      previousRun = currentRun;
      currentRun = run;
      void execute(run, draftBytes);
      return runResult(run);
    }),
  );

  function findRun(handle: string) {
    const run = [currentRun, previousRun].find((run) => run?.handle === handle);
    if (!run)
      throw new LocalRunError(
        "This result expired. The paired runner keeps the latest two results until its session ends.",
      );
    return run;
  }

  registerAppTool(
    server,
    "get_local_run",
    {
      ...pairingMeta,
      title: "Read local run evidence",
      inputSchema: { runHandle: tokenSchema },
      annotations: { readOnlyHint: true },
    },
    guarded(({ runHandle }) => runResult(findRun(runHandle))),
  );

  registerAppTool(
    server,
    "cancel_local_run",
    {
      ...pairingMeta,
      title: "Cancel local workflow execution",
      inputSchema: { runHandle: tokenSchema },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    guarded(({ runHandle }) => {
      const run = findRun(runHandle);
      if (running(run)) run.controller.abort();
      return runResult(run);
    }),
  );
}
