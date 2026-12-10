import {
  inspectWorkflow,
  WORKFLOW_EXAMPLE,
  type WorkflowInspection,
} from "@daggler/workflow";

export type WorkflowDocument = {
  sourceKind: "example" | "provided";
  path: string | null;
  source: string;
  inspection: WorkflowInspection;
};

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
  return { sourceKind, path, source, inspection: inspectWorkflow(source) };
}

export function exampleDocument() {
  return inspectDocument(
    "example",
    ".github/workflows/ci.yml",
    WORKFLOW_EXAMPLE,
  );
}

export function parseToolDocument(result?: Record<string, unknown>) {
  if (
    (result?.sourceKind !== "example" && result?.sourceKind !== "provided") ||
    (typeof result.path !== "string" && result.path !== null) ||
    typeof result.source !== "string"
  ) {
    return null;
  }
  return inspectDocument(result.sourceKind, result.path, result.source);
}
