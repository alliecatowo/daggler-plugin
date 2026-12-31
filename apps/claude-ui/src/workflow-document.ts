import {
  githubViewSchema,
  previewSchema,
  publishPreviewSchema,
  publishReceiptSchema,
  receiptSchema,
  repositoryWorkflowOriginSchema,
  repositoryWorkflowPath,
  runWorkflowOriginSchema,
  sandboxControlsSchema,
  type GitHubView,
  type PublishPreview,
  type PublishReceipt,
  type RepositoryWorkflowOrigin,
  type RunActionPreview,
  type RunActionReceipt,
  type RunWorkflowOrigin,
  type SandboxControls,
} from "@daggler/ci-contracts";
import { inspectWorkflow, type WorkflowInspection } from "@daggler/workflow";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

export const maxWorkflowBytes = 256 * 1024;
export const largeFileMessage =
  "This viewer supports YAML files up to 256 KiB.";

export type LocalFileVersion = {
  etag: string;
  source: string;
};

export type WorkflowDocument = {
  sourceKind: "example" | "provided" | "draft";
  documentId: string;
  path: string | null;
  base: string;
  baseRevision: number;
  chatEditRevision?: number;
  accepted?: boolean;
  source: string;
  revision: number;
  diff: string;
  newFile?: boolean;
  localOrigin?: { ref: string | null; branch: string | null; revision: string };
  pairedFilePath?: string;
  hostFile?: { etag: string };
  externalFile?: LocalFileVersion;
  githubSnapshot?: { origin: RunWorkflowOrigin; privateDrafts: boolean };
  origin?: RunWorkflowOrigin;
  fileOrigin?: RepositoryWorkflowOrigin;
  dispatch?: SandboxControls["dispatch"];
  inspection: WorkflowInspection;
};

export type WorkflowEnvironment = {
  transport: "http" | "stdio";
  localRun: boolean;
  githubAvailable?: boolean;
  actionlint: { available: boolean; version?: string };
};

export const environmentSchema = z.object({
  transport: z.enum(["http", "stdio"]),
  localRun: z.boolean(),
  githubAvailable: z.boolean().optional(),
  actionlint: z.object({
    available: z.boolean(),
    version: z.string().optional(),
  }),
});

export type RunActionView =
  (RunActionPreview & { approvalToken: string }) | RunActionReceipt;

export type PublishView =
  (PublishPreview & { approvalToken: string; diff: string }) | PublishReceipt;

export type ClaudeAppView =
  | { kind: "loading"; message?: string }
  | { kind: "cancelled" }
  | { kind: "home"; githubAvailable: boolean }
  | { kind: "ready"; document: WorkflowDocument }
  | { kind: "github"; view: GitHubView }
  | { kind: "run-action"; view: RunActionView }
  | { kind: "publish"; view: PublishView }
  | { kind: "error"; message: string };

const approvalTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export function inspectDocument(
  sourceKind: WorkflowDocument["sourceKind"],
  path: string | null,
  source: string,
): WorkflowDocument {
  if (new TextEncoder().encode(source).byteLength > maxWorkflowBytes) {
    throw new Error(largeFileMessage);
  }
  return {
    sourceKind,
    documentId: crypto.randomUUID(),
    path,
    base: source,
    baseRevision: 0,
    source,
    revision: 0,
    diff: "",
    inspection: inspectWorkflow(source),
  };
}

export function parseToolDocument(
  result?: Record<string, unknown>,
): WorkflowDocument | null {
  if (
    (result?.sourceKind !== "example" && result?.sourceKind !== "provided") ||
    (typeof result.path !== "string" && result.path !== null) ||
    typeof result.source !== "string"
  ) {
    return null;
  }
  const doc = inspectDocument(result.sourceKind, result.path, result.source);
  doc.newFile = result.newFile === true;
  doc.localOrigin = z
    .object({
      ref: z.string().nullable(),
      branch: z.string().nullable(),
      revision: z.string(),
    })
    .safeParse(result.localOrigin).data;
  const file = repositoryWorkflowOriginSchema.safeParse(result.fileOrigin);
  if (
    result.sourceKind === "provided" &&
    file.success &&
    file.data.path === result.path
  ) {
    doc.fileOrigin = file.data;
    doc.dispatch = sandboxControlsSchema.shape.dispatch.safeParse(
      result.dispatch,
    ).data;
  }
  const origin = runWorkflowOriginSchema.safeParse(result.githubSnapshot);
  if (result.sourceKind === "provided" && origin.success) {
    const snap = result.githubSnapshot as Record<string, unknown>;
    doc.githubSnapshot = {
      origin: origin.data,
      privateDrafts: snap.privateDrafts === true,
    };
  }
  return doc;
}

export function parseDraftDocument(
  data: Record<string, unknown> | undefined,
  meta: Record<string, unknown> | undefined,
): WorkflowDocument | null {
  if (
    data?.sourceKind !== "draft" ||
    typeof data.draftId !== "string" ||
    !z.uuid().safeParse(data.draftId).success ||
    typeof data.path !== "string" ||
    !repositoryWorkflowPath.safeParse(data.path).success ||
    typeof data.revision !== "number" ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 0 ||
    typeof meta?.source !== "string" ||
    typeof meta.diff !== "string"
  ) {
    return null;
  }
  return {
    ...inspectDocument("draft", data.path, meta.source),
    documentId: data.draftId,
    revision: data.revision,
    accepted: data.accepted === true,
    diff: meta.diff,
    origin: runWorkflowOriginSchema.safeParse(data.origin).data,
    fileOrigin: repositoryWorkflowOriginSchema.safeParse(data.fileOrigin).data,
  };
}

function parseFileVersion(
  meta: Record<string, unknown> | undefined,
): string | undefined {
  const version = meta?.fileVersion;
  if (typeof version === "string" && version.length > 0) return version;
  if (version && typeof version === "object") {
    const etag = (version as { etag?: unknown }).etag;
    if (typeof etag === "string" && etag.length > 0) return etag;
  }
  return undefined;
}

export function parseToolResult(result: CallToolResult): ClaudeAppView {
  const structured = result.structuredContent as
    Record<string, unknown> | undefined;
  const meta = result._meta as Record<string, unknown> | undefined;

  if (result.isError) {
    const text = result.content.find((c) => c.type === "text");
    return {
      kind: "error",
      message:
        text && "text" in text && text.text
          ? text.text
          : "The tool returned an error.",
    };
  }

  if (structured?.kind === "workspace-home") {
    return {
      kind: "home",
      githubAvailable: meta?.githubAvailable === true,
    };
  }
  if (structured?.kind === "workflow-builder-cancelled") {
    return { kind: "cancelled" };
  }

  const gh = githubViewSchema.safeParse(structured);
  if (gh.success) return { kind: "github", view: gh.data };

  const runReceipt = receiptSchema.safeParse(structured);
  if (runReceipt.success) return { kind: "run-action", view: runReceipt.data };

  const publishReceipt = publishReceiptSchema.safeParse(structured);
  if (publishReceipt.success)
    return { kind: "publish", view: publishReceipt.data };

  const approvalToken = approvalTokenSchema.safeParse(meta?.approvalToken);
  const publishPreview = publishPreviewSchema.safeParse(structured);
  if (
    publishPreview.success &&
    approvalToken.success &&
    typeof meta?.diff === "string"
  ) {
    return {
      kind: "publish",
      view: {
        ...publishPreview.data,
        approvalToken: approvalToken.data,
        diff: meta.diff,
      },
    };
  }

  const runPreview = previewSchema.safeParse(structured);
  if (runPreview.success && approvalToken.success) {
    return {
      kind: "run-action",
      view: { ...runPreview.data, approvalToken: approvalToken.data },
    };
  }

  const draft = parseDraftDocument(structured, meta);
  if (draft) return { kind: "ready", document: draft };

  try {
    const wrapped = meta?.workflowDocument;
    const candidate =
      wrapped && typeof wrapped === "object"
        ? (wrapped as Record<string, unknown>)
        : {
            ...structured,
            ...(typeof meta?.source === "string" && { source: meta.source }),
            ...(meta?.dispatch !== undefined && { dispatch: meta.dispatch }),
          };
    const doc = parseToolDocument(candidate);
    if (doc) {
      if (doc.localOrigin && doc.localOrigin.ref === null && doc.path) {
        const etag = parseFileVersion(meta);
        if (etag) {
          doc.hostFile = { etag };
          if (
            typeof meta?.filePath === "string" &&
            !/[\r\n\0]/.test(meta.filePath)
          ) {
            const normalized = meta.filePath.replaceAll("\\", "/");
            if (
              (normalized.startsWith("/") || /^[a-z]:\//i.test(normalized)) &&
              normalized.endsWith("/" + doc.path)
            ) {
              doc.pairedFilePath = meta.filePath;
            }
          }
        }
      }
      return { kind: "ready", document: doc };
    }
  } catch (error) {
    return {
      kind: "error",
      message: error instanceof Error ? error.message : largeFileMessage,
    };
  }

  return {
    kind: "error",
    message: "The server did not return a readable workflow result.",
  };
}

export function parseSafeHttpsUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}
