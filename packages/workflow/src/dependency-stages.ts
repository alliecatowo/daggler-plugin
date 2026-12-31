import type { WorkflowEdge, WorkflowJob } from "./schema.ts";

/** Partition jobs by their earliest dependency stage. A cycle or invalid graph returns null. */
export function dependencyStages(
  jobs: WorkflowJob[],
  edges: WorkflowEdge[],
): WorkflowJob[][] | null {
  const requests = new Map<string, number>();
  const dependents = new Map<string, WorkflowJob[]>();
  const byId = new Map<string, WorkflowJob>();
  for (const job of jobs) {
    if (byId.has(job.id)) return null;
    requests.set(job.id, 0);
    dependents.set(job.id, []);
    byId.set(job.id, job);
  }
  for (const { source, target } of edges) {
    const targetJob = byId.get(target);
    const sourceDependents = dependents.get(source);
    const count = requests.get(target);
    if (!targetJob || !sourceDependents || count === undefined) return null;
    requests.set(target, count + 1);
    sourceDependents.push(targetJob);
  }
  const stages: WorkflowJob[][] = [];
  let ready = jobs.filter((job) => requests.get(job.id) === 0);
  let placed = 0;
  while (ready.length) {
    stages.push(ready);
    placed += ready.length;
    const next: WorkflowJob[] = [];
    for (const job of ready) {
      for (const target of dependents.get(job.id) ?? []) {
        const current = requests.get(target.id);
        if (current === undefined) return null;
        const count = current - 1;
        requests.set(target.id, count);
        if (count === 0) next.push(target);
      }
    }
    ready = next;
  }
  return placed === jobs.length ? stages : null;
}
