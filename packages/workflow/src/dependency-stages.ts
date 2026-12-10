import type { WorkflowEdge, WorkflowJob } from "./schema.ts";

/** Partition jobs by their earliest dependency stage. A cycle has no complete order. */
export function dependencyStages(
  jobs: WorkflowJob[],
  edges: WorkflowEdge[],
): WorkflowJob[][] | null {
  const requests = new Map(jobs.map((job) => [job.id, 0]));
  const dependents = new Map(jobs.map((job) => [job.id, [] as WorkflowJob[]]));
  const byId = new Map(jobs.map((job) => [job.id, job]));
  for (const { source, target } of edges) {
    requests.set(target, requests.get(target)! + 1);
    dependents.get(source)!.push(byId.get(target)!);
  }
  const stages: WorkflowJob[][] = [];
  let ready = jobs.filter((job) => requests.get(job.id) === 0);
  let placed = 0;
  while (ready.length) {
    stages.push(ready);
    placed += ready.length;
    const next = [];
    for (const job of ready) {
      for (const target of dependents.get(job.id)!) {
        const count = requests.get(target.id)! - 1;
        requests.set(target.id, count);
        if (count === 0) next.push(target);
      }
    }
    ready = next;
  }
  return placed === jobs.length ? stages : null;
}
