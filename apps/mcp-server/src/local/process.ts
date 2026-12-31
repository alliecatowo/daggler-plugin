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
    onForceKill?: () => void;
  },
) {
  return new Promise<CommandResult>((resolve, reject) => {
    if (options.signal?.aborted) {
      resolve({ code: null, output: "", truncated: false, timedOut: false });
      return;
    }

    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let truncated = false;
    let timedOut = false;
    let settled = false;
    let stopping = false;
    let forceKill: NodeJS.Timeout | undefined;

    const cleanup = () => {
      clearTimeout(timer);
      if (forceKill) clearTimeout(forceKill);
      options.signal?.removeEventListener("abort", stop);
    };

    const stop = () => {
      if (stopping || settled) return;
      stopping = true;
      try {
        child.kill("SIGINT");
      } catch {
        // Child may already have exited.
      }
      forceKill = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Child may already have exited.
        }
        options.onForceKill?.();
      }, 8000);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    options.signal?.addEventListener("abort", stop, { once: true });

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

    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ code, output, truncated, timedOut });
    });
  });
}
