import { useEffect, useState } from "react";
import { workflowInspectionSchema } from "@daggler/workflow";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { WorkflowDocument } from "./workflow-document";
import { z } from "zod";

export const environmentSchema = z.object({
  transport: z.enum(["http", "stdio"]),
  localRun: z.boolean(),
  githubAvailable: z.boolean().optional(),
  actionlint: z.object({
    available: z.boolean(),
    version: z.string().optional(),
  }),
});
export type WorkflowEnvironment = z.infer<typeof environmentSchema>;
export type WorkflowTool = (
  name: string,
  args: Record<string, unknown>,
) => Promise<CallToolResult>;
const lintResult = z.object({
  revision: z.number().int().nonnegative(),
  version: z.string(),
  diagnostics: workflowInspectionSchema.shape.diagnostics,
});
type Report = {
  source: string;
  revision: number;
  id: string;
  result?: z.infer<typeof lintResult>;
  message?: string;
};

export function useWorkflowLint(
  document: WorkflowDocument,
  environment: WorkflowEnvironment | undefined,
  call: WorkflowTool,
  editing: boolean,
) {
  const { source, revision, documentId: id } = document;
  const [report, setReport] = useState<Report>();
  const [requested, setRequested] = useState<{
    id: string;
    revision: number;
    source: string;
  }>();
  const remote =
    editing &&
    environment?.transport === "http" &&
    environment.actionlint.available;
  const manual =
    remote &&
    requested?.id === id &&
    requested.revision === revision &&
    requested.source === source;
  const enabled =
    manual ||
    (environment?.transport === "stdio" &&
      environment.actionlint.available &&
      editing);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const timer = window.setTimeout(
      async () => {
        try {
          const response = await call("lint_workflow_actionlint", {
            source,
            revision,
          });
          if (response.isError) {
            const reason = response.content.find((c) => c.type === "text");
            throw new Error(
              reason?.text || "actionlint could not check this revision.",
            );
          }
          const result = lintResult.parse(response.structuredContent);
          if (result.revision !== revision)
            throw new Error("actionlint returned a different revision.");
          if (current) setReport({ source, revision, id, result });
        } catch (error) {
          if (current)
            setReport({
              source,
              revision,
              id,
              message:
                error instanceof Error && !(error instanceof z.ZodError)
                  ? error.message
                  : "actionlint returned an unreadable result.",
            });
        }
      },
      manual ? 0 : 450,
    );
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [enabled, manual, requested, source, revision, id, call]);
  const latest =
    report?.id === id &&
    report.source === source &&
    report.revision === revision
      ? report
      : undefined;
  return {
    report: latest,
    pending: Boolean(enabled && !latest),
    runRemote: remote
      ? () => {
          setReport(undefined);
          setRequested({ id, revision, source });
        }
      : undefined,
  };
}
