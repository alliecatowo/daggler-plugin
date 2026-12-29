import {
  githubViewSchema,
  parseGitHubAppPath,
  previewSchema,
  publishPreviewSchema,
  publishReceiptSchema,
  receiptSchema,
  type GitHubView,
} from "@daggler/ci-contracts";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { GitHubReadRequest } from "../github-read-recovery";
import { pairedFileVersion, writableFile } from "../host-workflow-file";
import type { PublishView } from "../publish-approval";
import type { RunActionView } from "../run-approval";
import {
  largeFileMessage,
  parseDraftDocument,
  parseToolDocument,
  type WorkflowDocument,
} from "../workflow-document";

export type JobLogSelection = { jobId: number; stepNumber?: number };
export type GitHubRunList = Extract<GitHubView, { kind: "github-runs" }>;

export type ViewerState =
  | { kind: "cancelled" }
  | { kind: "loading"; message?: string }
  | {
      kind: "home";
      githubAvailable: boolean;
      pendingWorkflow?: WorkflowDocument;
    }
  | { kind: "ready"; document: WorkflowDocument }
  | {
      kind: "github";
      view: GitHubView;
      logReturn?: JobLogSelection;
      runHistory?: GitHubRunList;
    }
  | { kind: "run-action"; view: RunActionView }
  | { kind: "publish"; view: PublishView }
  | {
      kind: "error";
      message: string;
      retry?: GitHubReadRequest;
      runHistory?: GitHubRunList;
    };

export function updateVisibleDraft(
  current: ViewerState,
  document: WorkflowDocument,
): ViewerState {
  if (
    document.sourceKind !== "draft" ||
    current.kind !== "ready" ||
    current.document.sourceKind !== "draft" ||
    current.document.documentId !== document.documentId ||
    current.document.path !== document.path ||
    current.document.revision > document.revision ||
    (current.document.revision === document.revision &&
      (current.document.accepted || !document.accepted))
  )
    return current;
  return { kind: "ready", document };
}

export function deepLinkTool(path: string): GitHubReadRequest | undefined {
  const target = parseGitHubAppPath(path);
  if (target)
    return "runId" in target
      ? { name: "get_workflow_run", arguments: target }
      : { name: "list_workflow_runs", arguments: target };
}

export function interruptedReadView(retry: GitHubReadRequest): ViewerState {
  return {
    kind: "error",
    message: "Retry your previous GitHub read to check the current connection.",
    retry,
  };
}

export function toolView(
  result: CallToolResult,
  retry?: GitHubReadRequest,
): ViewerState {
  if (result.isError) {
    const message = result.content.find((entry) => entry.type === "text");
    return {
      kind: "error",
      message: message?.text ?? "GitHub could not complete the request.",
      retry,
    };
  }
  if (result.structuredContent?.kind === "workspace-home")
    return {
      kind: "home",
      githubAvailable: result._meta?.githubAvailable === true,
    };
  if (result.structuredContent?.kind === "workflow-builder-cancelled")
    return { kind: "cancelled" };
  const github = githubViewSchema.safeParse(result.structuredContent);
  if (github.success) return { kind: "github", view: github.data };
  const receipt = receiptSchema.safeParse(result.structuredContent);
  if (receipt.success) return { kind: "run-action", view: receipt.data };
  const preview = previewSchema.safeParse(result.structuredContent);
  const approvalToken = result._meta?.approvalToken;
  const publishReceipt = publishReceiptSchema.safeParse(
    result.structuredContent,
  );
  if (publishReceipt.success)
    return { kind: "publish", view: publishReceipt.data };
  const publishPreview = publishPreviewSchema.safeParse(
    result.structuredContent,
  );
  const diff = result._meta?.diff;
  if (
    publishPreview.success &&
    typeof approvalToken === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(approvalToken) &&
    typeof diff === "string"
  ) {
    return {
      kind: "publish",
      view: { ...publishPreview.data, approvalToken, diff },
    };
  }
  if (
    preview.success &&
    typeof approvalToken === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(approvalToken)
  ) {
    return { kind: "run-action", view: { ...preview.data, approvalToken } };
  }

  try {
    const draft = parseDraftDocument(result.structuredContent, result._meta);
    if (draft) return { kind: "ready", document: draft };

    const metadata = result._meta?.workflowDocument;
    const document = parseToolDocument(
      metadata && typeof metadata === "object"
        ? (metadata as Record<string, unknown>)
        : {
            ...result.structuredContent,
            ...(typeof result._meta?.source === "string" && {
              source: result._meta.source,
            }),
            dispatch: result._meta?.dispatch,
          },
    );
    if (
      document?.localOrigin &&
      document.localOrigin.ref === null &&
      document.path
    ) {
      const version = pairedFileVersion(result, document.path);
      if (version) {
        document.hostFile = writableFile(version);
        const filePath = result._meta?.filePath;
        if (typeof filePath === "string" && !/[\r\n\0]/.test(filePath)) {
          const normalized = filePath.replaceAll("\\", "/");
          if (
            (normalized.startsWith("/") || /^[a-z]:\//i.test(normalized)) &&
            normalized.endsWith("/" + document.path)
          ) {
            document.pairedFilePath = filePath;
          }
        }
      }
    }
    return document
      ? {
          kind: "ready",
          document: {
            ...document,
            githubAvailable: result._meta?.githubAvailable === true,
          },
        }
      : {
          kind: "error",
          message: "The host did not return a readable workflow.",
        };
  } catch (error) {
    return {
      kind: "error",
      message:
        error instanceof Error && error.message === largeFileMessage
          ? largeFileMessage
          : "The host did not return a readable workflow.",
    };
  }
}
