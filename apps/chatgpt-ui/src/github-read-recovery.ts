import {
  jobLogInputSchema,
  repositoryListInputSchema,
  repositoryWorkflowInput,
  runDetailsInputSchema,
  runInput,
  runListInputSchema,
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
  z.object({ name: z.literal("open_run_workflow"), arguments: runInput }),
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
type PrivateWidgetState = { privateContent?: { pendingGitHubRead?: unknown } };

function widgetBridge() {
  return (
    window as Window & {
      openai?: {
        widgetState?: PrivateWidgetState;
        setWidgetState?: (state: PrivateWidgetState) => void;
      };
    }
  ).openai;
}

export function readPendingGitHubRead() {
  try {
    const parsed = pendingReadSchema.safeParse(
      widgetBridge()?.widgetState?.privateContent?.pendingGitHubRead,
    );
    if (parsed.success) return parsed.data;
  } catch {
    // The current widget can still retry requests without host persistence.
  }
}

export function savePendingGitHubRead(pendingRead: PendingRead | undefined) {
  try {
    widgetBridge()?.setWidgetState?.({
      privateContent: pendingRead ? { pendingGitHubRead: pendingRead } : {},
    });
  } catch {
    // The current widget can still retry requests without host persistence.
  }
}
