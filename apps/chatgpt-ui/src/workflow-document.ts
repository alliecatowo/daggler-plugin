import {
  repositoryWorkflowPath,
  repositoryWorkflowOriginSchema,
  runWorkflowOriginSchema,
  sandboxControlsSchema,
  type RepositoryWorkflowOrigin,
  type SandboxControls,
  type RunWorkflowOrigin,
} from "@daggler/ci-contracts";
import { inspectWorkflow, type WorkflowInspection } from "@daggler/workflow";

import { z } from "zod";
import type { FileVersion } from "./host-workflow-file";
import { defaultFixture, type WorkspaceFixture } from "./workspace-fixtures";

export type DraftDecision = "accept" | "discard";

export type WorkflowDocument = {
  sourceKind: "example" | "provided" | "draft";
  fixture?: WorkspaceFixture;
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
  builder?: boolean;
  localOrigin?: { ref: string | null; branch: string | null; revision: string };
  pairedFilePath?: string;
  hostWorkflow?: { label: string; workspacePath?: string };
  externalFile?: FileVersion;
  hostFile?: { uri: string; etag: string };
  initialView?: "source" | "diff" | "fields";
  githubAvailable?: boolean;
  githubSnapshot?: { origin: RunWorkflowOrigin; privateDrafts: boolean };
  origin?: RunWorkflowOrigin;
  fileOrigin?: RepositoryWorkflowOrigin;
  fileDrafts?: boolean;
  dispatch?: SandboxControls["dispatch"];
  inspection: WorkflowInspection;
};

export function isRepositorySnapshot(document: WorkflowDocument) {
  return (
    document.sourceKind === "provided" &&
    Boolean(document.githubSnapshot || document.fileOrigin)
  );
}

export const maxWorkflowBytes = 256 * 1024;
export const largeFileMessage =
  "This viewer supports YAML files up to 256 KiB.";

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
    ...(sourceKind === "example" && { fixture: defaultFixture }),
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

export function parseToolDocument(result?: Record<string, unknown>) {
  if (
    (result?.sourceKind !== "example" && result?.sourceKind !== "provided") ||
    (typeof result.path !== "string" && result.path !== null) ||
    typeof result.source !== "string"
  ) {
    return null;
  }
  const document = inspectDocument(
    result.sourceKind,
    result.path,
    result.source,
  );
  document.builder = result.view === "create";
  document.newFile = result.newFile === true;
  document.localOrigin = z
    .object({
      ref: z.string().nullable(),
      branch: z.string().nullable(),
      revision: z.string(),
    })
    .safeParse(result.localOrigin).data;
  if (document.localOrigin || (document.newFile && result.view === "source"))
    document.initialView = "source";
  const snapshot = result.githubSnapshot;
  const file = repositoryWorkflowOriginSchema.safeParse(result.fileOrigin);
  if (
    result.sourceKind === "provided" &&
    file.success &&
    file.data.path === result.path
  ) {
    document.fileOrigin = file.data;
    document.fileDrafts = result.privateDrafts === true;
    document.dispatch = sandboxControlsSchema.shape.dispatch.safeParse(
      result.dispatch,
    ).data;
    document.initialView = "source";
  }
  if (result.view === "fields" && document.inspection.kind === "workflow")
    document.initialView = "fields";
  const origin = runWorkflowOriginSchema.safeParse(snapshot);
  if (result.sourceKind === "provided" && origin.success) {
    document.githubSnapshot = {
      origin: origin.data,
      privateDrafts:
        snapshot !== null &&
        typeof snapshot === "object" &&
        "privateDrafts" in snapshot &&
        snapshot.privateDrafts === true,
    };
  }
  return document;
}

export function parseDraftDocument(
  data: Record<string, unknown> | undefined,
  meta: Record<string, unknown> | undefined,
) {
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
  )
    return null;
  return {
    ...inspectDocument("draft", data.path, meta.source),
    documentId: data.draftId,
    revision: data.revision,
    accepted: data.accepted === true,
    diff: meta.diff,
    initialView: data.view === "diff" ? ("diff" as const) : undefined,
    origin: runWorkflowOriginSchema.safeParse(data.origin).data,
    fileOrigin: repositoryWorkflowOriginSchema.safeParse(data.fileOrigin).data,
  };
}
