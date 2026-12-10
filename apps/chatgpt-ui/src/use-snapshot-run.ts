import {
  runDetailsSchema,
  type RunWorkflowOrigin,
} from "@daggler/ci-contracts";
import { useEffect, useState } from "react";
import {
  matchingGraphExecution,
  type GraphExecution,
} from "./workflow-graph-evidence";
import type { WorkflowTool } from "./workflow-lint";

export function useSnapshotRun(
  origin: RunWorkflowOrigin | undefined,
  read: WorkflowTool,
) {
  const [execution, setExecution] = useState<GraphExecution>();
  useEffect(() => {
    if (!origin) return;
    const { owner, repo, runId, attempt } = origin;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const result = await read("get_workflow_run", {
          owner,
          repo,
          runId,
          attempt,
        });
        if (!current) return;
        const parsed = runDetailsSchema.safeParse(result.structuredContent);
        const exact =
          !result.isError && parsed.success
            ? matchingGraphExecution(origin, parsed.data)
            : undefined;
        setExecution(exact);
        if (exact && exact.run.status !== "completed")
          timer = setTimeout(refresh, 12000);
      } catch {
        if (current) setExecution(undefined);
      }
    }
    void refresh();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [origin, read]);
  return matchingGraphExecution(origin, execution);
}
