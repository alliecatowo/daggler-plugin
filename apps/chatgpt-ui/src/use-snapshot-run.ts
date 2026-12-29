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

const BASE_POLL_MS = 12_000;
const MAX_POLL_MS = 60_000;

export function useSnapshotRun(
  origin: RunWorkflowOrigin | undefined,
  read: WorkflowTool,
) {
  const [execution, setExecution] = useState<GraphExecution>();
  const owner = origin?.owner;
  const repo = origin?.repo;
  const runId = origin?.runId;
  const attempt = origin?.attempt;
  const workflowId = origin?.workflowId;
  const headSha = origin?.headSha;

  useEffect(() => {
    if (
      !owner ||
      !repo ||
      runId === undefined ||
      attempt === undefined ||
      !headSha
    )
      return;
    let current = true;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const targetOrigin: RunWorkflowOrigin = {
      owner,
      repo,
      runId,
      attempt,
      headSha,
      ...(workflowId !== undefined && { workflowId }),
    };

    function schedule(ms: number) {
      if (!current) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (document.visibilityState === "hidden") {
          schedule(ms);
          return;
        }
        void refresh();
      }, ms);
    }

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
            ? matchingGraphExecution(targetOrigin, parsed.data)
            : undefined;
        failures = 0;
        setExecution(exact);
        if (exact && exact.run.status !== "completed") {
          schedule(BASE_POLL_MS);
        }
      } catch {
        if (!current) return;
        failures += 1;
        setExecution(undefined);
        if (failures <= 4) {
          schedule(Math.min(MAX_POLL_MS, BASE_POLL_MS * 2 ** (failures - 1)));
        }
      }
    }

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    void refresh();
    return () => {
      current = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [owner, repo, runId, attempt, workflowId, headSha, read]);

  return matchingGraphExecution(origin, execution);
}
