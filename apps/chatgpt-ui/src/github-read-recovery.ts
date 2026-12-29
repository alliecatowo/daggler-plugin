import {
  jobLogInputSchema,
  repositoryListInputSchema,
  repositoryWorkflowInput,
  runDetailsInputSchema,
  runInput,
  runListInputSchema,
  runWorkflowSourceInputSchema,
  workflowListInputSchema,
} from "@daggler/ci-contracts";
import { z } from "zod";

export const githubReadRequestSchema = z.discriminatedUnion("name", [
  z.object({
    name: z.literal("list_repositories"),
    arguments: repositoryListInputSchema,
  }),
  z.object({
    name: z.literal("list_workflow_runs"),
    arguments: runListInputSchema,
  }),
  z.object({
    name: z.literal("list_repository_workflows"),
    arguments: workflowListInputSchema,
  }),
  z.object({
    name: z.literal("get_workflow_run"),
    arguments: runDetailsInputSchema,
  }),
  z.object({
    name: z.literal("get_failed_job_log"),
    arguments: jobLogInputSchema,
  }),
  z.object({ name: z.literal("get_job_log"), arguments: jobLogInputSchema }),
  z.object({ name: z.literal("get_commit_checks"), arguments: runInput }),
  z.object({
    name: z.literal("open_run_workflow"),
    arguments: runWorkflowSourceInputSchema,
  }),
  z.object({
    name: z.literal("open_repository_workflow"),
    arguments: repositoryWorkflowInput,
  }),
]);

export type GitHubReadRequest = z.infer<typeof githubReadRequestSchema>;
const pendingReadSchema = z.object({
  entrypoint: z.string().startsWith("/").max(512),
  request: githubReadRequestSchema,
});
type PendingRead = z.infer<typeof pendingReadSchema>;
type PrivateWidgetState = Record<string, unknown> & {
  privateContent?: Record<string, unknown> & { pendingGitHubRead?: unknown };
};

const SESSION_STORAGE_KEY = "daggler:pendingGitHubRead";

function widgetBridge() {
  return (
    window as Window & {
      openai?: {
        widgetState?: PrivateWidgetState;
        setWidgetState?: (state: PrivateWidgetState) => void | Promise<void>;
      };
    }
  ).openai;
}

export function readPendingGitHubRead(): PendingRead | undefined {
  try {
    const parsed = pendingReadSchema.safeParse(
      widgetBridge()?.widgetState?.privateContent?.pendingGitHubRead,
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Fall back to sessionStorage when host widgetState is unavailable.
  }
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = pendingReadSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {
    // The current widget can still retry requests without storage.
  }
  return undefined;
}

export function savePendingGitHubRead(pendingRead: PendingRead | undefined) {
  try {
    const bridge = widgetBridge();
    if (bridge?.setWidgetState) {
      const existing =
        bridge.widgetState && typeof bridge.widgetState === "object"
          ? bridge.widgetState
          : {};
      const existingPrivate =
        existing.privateContent && typeof existing.privateContent === "object"
          ? { ...existing.privateContent }
          : {};
      if (pendingRead) {
        existingPrivate.pendingGitHubRead = pendingRead;
      } else {
        delete existingPrivate.pendingGitHubRead;
      }
      const result = bridge.setWidgetState({
        ...existing,
        privateContent: existingPrivate,
      });
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch(() => {});
      }
    }
  } catch {
    // Fall through to sessionStorage backup.
  }
  try {
    if (pendingRead) {
      window.sessionStorage.setItem(
        SESSION_STORAGE_KEY,
        JSON.stringify(pendingRead),
      );
    } else {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}
