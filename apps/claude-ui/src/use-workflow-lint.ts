import {
  actionlintJobKeyRepair,
  workflowInspectionSchema,
  type WorkflowDiagnostic,
} from "@daggler/workflow";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { useEffect, useState } from "react";
import { z } from "zod";
import type {
  WorkflowDocument,
  WorkflowEnvironment,
} from "./workflow-document";

const lintResultSchema = z.object({
  revision: z.number().int().nonnegative(),
  version: z.string(),
  diagnostics: workflowInspectionSchema.shape.diagnostics,
});

type LintReport = {
  documentId: string;
  revision: number;
  source: string;
  version?: string;
  diagnostics?: WorkflowDiagnostic[];
  message?: string;
};

export function useWorkflowLint(
  document: WorkflowDocument | undefined,
  environment: WorkflowEnvironment | undefined,
  readTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<CallToolResult>,
  editing: boolean,
) {
  const [report, setReport] = useState<LintReport>();
  const [manualRequest, setManualRequest] = useState<{
    documentId: string;
    revision: number;
    source: string;
  }>();

  const documentId = document?.documentId;
  const revision = document?.revision ?? 0;
  const source = document?.source;

  const autoStdio = Boolean(
    editing &&
    document &&
    environment?.transport === "stdio" &&
    environment.actionlint.available,
  );
  const canRunRemote = Boolean(
    editing &&
    document &&
    environment?.transport === "http" &&
    environment.actionlint.available,
  );
  const triggeredRemote = Boolean(
    canRunRemote &&
    manualRequest &&
    manualRequest.documentId === documentId &&
    manualRequest.revision === revision &&
    manualRequest.source === source,
  );
  const enabled = autoStdio || triggeredRemote;

  useEffect(() => {
    if (!enabled || !documentId || source === undefined) return;
    let cancelled = false;
    const timer = window.setTimeout(
      async () => {
        try {
          const response = await readTool("lint_workflow_actionlint", {
            source,
            revision,
          });
          if (cancelled) return;
          if (response.isError) {
            const text = response.content.find((c) => c.type === "text");
            throw new Error(
              text && "text" in text && text.text
                ? text.text
                : "actionlint could not check this revision.",
            );
          }
          const parsed = lintResultSchema.parse(response.structuredContent);
          if (parsed.revision !== revision) {
            throw new Error("actionlint returned a different revision.");
          }
          const diagnostics = parsed.diagnostics.map((item) => {
            const repair = item.repair ?? actionlintJobKeyRepair(item);
            return repair ? { ...item, repair } : item;
          });
          if (!cancelled) {
            setReport({
              documentId,
              revision,
              source,
              version: parsed.version,
              diagnostics,
            });
          }
        } catch (error) {
          if (!cancelled) {
            setReport({
              documentId,
              revision,
              source,
              message:
                error instanceof Error && !(error instanceof z.ZodError)
                  ? error.message
                  : "actionlint returned an unreadable result.",
            });
          }
        }
      },
      triggeredRemote ? 0 : 450,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, triggeredRemote, documentId, revision, source, readTool]);

  const current =
    report &&
    document &&
    report.documentId === document.documentId &&
    report.revision === document.revision &&
    report.source === document.source
      ? report
      : undefined;

  return {
    version: current?.version ?? environment?.actionlint.version,
    diagnostics: current?.diagnostics ?? [],
    message: current?.message,
    checked: Boolean(current?.diagnostics),
    pending: Boolean(enabled && !current),
    runRemote: canRunRemote
      ? () => {
          if (!document) return;
          setReport(undefined);
          setManualRequest({
            documentId: document.documentId,
            revision: document.revision,
            source: document.source,
          });
        }
      : undefined,
  };
}
