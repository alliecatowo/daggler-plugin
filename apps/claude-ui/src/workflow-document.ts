import {
  repositoryWorkflowOriginSchema,
  repositoryWorkflowPath,
  runWorkflowOriginSchema,
  sandboxControlsSchema,
  type RepositoryWorkflowOrigin,
  type RunWorkflowOrigin,
  type SandboxControls,
} from "@daggler/ci-contracts";
import { inspectWorkflow, type WorkflowInspection } from "@daggler/workflow";
import { z } from "zod";

export const maxWorkflowBytes = 256 * 1024;
export const largeFileMessage =
  "This viewer supports YAML files up to 256 KiB.";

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

export function parseSafeHttpsUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}
