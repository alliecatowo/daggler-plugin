import { spawn } from "node:child_process";

interface CommandResult {
  code: number | null;
  output: string;
  truncated: boolean;
  timedOut: boolean;
}

export const maxCommandOutput = 48 * 1024;

export function runCommand(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    signal?: AbortSignal;
    onLine?: (line: string, clipped: boolean) => void;
  },
) {
  return new Promise<CommandResult>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let truncated = false;
    let timedOut = false;
    let forceKill: NodeJS.Timeout | undefined;
    const stop = () => {
      child.kill("SIGINT");
      forceKill ??= setTimeout(() => child.kill("SIGKILL"), 8000);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    options.signal?.addEventListener("abort", stop, { once: true });
    if (options.signal?.aborted) stop();

    for (const stream of [child.stdout, child.stderr]) {
      let pending = "";
      let clipped = false;
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        if (output.length > maxCommandOutput) {
          truncated = true;
          output = output.slice(-maxCommandOutput);
        }
        if (!options.onLine) return;
        // Keep stdout and stderr independent when either contains a split record.
        const lines = chunk.split("\n");
        for (const [index, line] of lines.entries()) {
          if (!clipped) {
            pending += line;
            // Encoded JSON can escape one character as up to six ASCII characters.
            if (pending.length > maxCommandOutput * 6) {
              pending = "";
              clipped = true;
            }
          }
          if (index === lines.length - 1) break;
          options.onLine(pending.replace(/\r$/, ""), clipped);
          pending = "";
          clipped = false;
        }
      });
      stream.once("end", () => {
        if (pending || clipped) options.onLine?.(pending, clipped);
      });
    }
    let spawnError: unknown;
    child.once("error", (error) => (spawnError = error));
    child.once("close", (code) => {
      clearTimeout(timer);
      clearTimeout(forceKill);
      options.signal?.removeEventListener("abort", stop);
      if (spawnError) reject(spawnError);
      else resolve({ code, output, truncated, timedOut });
    });
  });
}
