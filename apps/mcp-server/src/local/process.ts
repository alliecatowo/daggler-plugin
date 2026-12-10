import { spawn } from "node:child_process";

interface CommandResult {
  code: number | null;
  output: string;
  truncated: boolean;
  timedOut: boolean;
}

const maxOutput = 48 * 1024;

export function runCommand(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    signal?: AbortSignal;
    onOutput?: (output: string, truncated: boolean) => void;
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
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        if (output.length > maxOutput) {
          truncated = true;
          output = output.slice(-maxOutput);
        }
        options.onOutput?.(output, truncated);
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
