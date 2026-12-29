import type { WorkflowDiagnostic } from "./schema.ts";

export const MAX_WORKFLOW_SOURCE_LENGTH = 256 * 1024;
export const MAX_STEP_INDEX = 9999;

export const UNSAFE_IDENTIFIERS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function isSafeIdentifier(value: string): boolean {
  return !UNSAFE_IDENTIFIERS.has(value);
}

export type Report = (
  code: string,
  message: string,
  path: (string | number)[],
  options?: Partial<Pick<WorkflowDiagnostic, "severity" | "repair">>,
) => void;

export const KNOWN_VALID_JOB_KEYS = new Set([
  "name",
  "runs-on",
  "needs",
  "if",
  "permissions",
  "environment",
  "concurrency",
  "outputs",
  "env",
  "defaults",
  "steps",
  "timeout-minutes",
  "strategy",
  "continue-on-error",
  "container",
  "services",
  "uses",
  "with",
  "secrets",
  "snapshot",
  "cache-mode",
]);
