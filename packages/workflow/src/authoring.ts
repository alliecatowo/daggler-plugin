import { stringify } from "yaml";
import type { WorkflowEditCommand, WorkflowEditStep } from "./edits.ts";

export type JobDefinition = Extract<WorkflowEditCommand, { type: "job.add" }>;

export function stepValue(step: WorkflowEditStep) {
  const name = step.name ? { name: step.name } : {};
  if (step.type === "run") return { ...name, run: step.run };
  const hasWith = step.with && Object.keys(step.with).length > 0;
  return { ...name, uses: step.uses, ...(hasWith && { with: step.with }) };
}

export function jobValue(job: JobDefinition) {
  const needs = [...new Set(job.needs)];
  return {
    ...(job.name && { name: job.name }),
    "runs-on": job.runsOn,
    ...(needs.length && { needs }),
    steps: job.steps.map(stepValue),
  };
}

export function jobYaml(job: JobDefinition) {
  return stringify(
    { [job.jobId]: jobValue(job) },
    { lineWidth: 0, blockQuote: false },
  );
}

export function stepYaml(step: WorkflowEditStep) {
  return stringify([stepValue(step)], { lineWidth: 0, blockQuote: false });
}

export function workflowYaml(
  name: string,
  trigger: "workflow_dispatch" | "pull_request" | "push",
  jobs: JobDefinition[],
) {
  const jobEntries = new Map<string, ReturnType<typeof jobValue>>();
  for (const job of jobs) {
    if (jobEntries.has(job.jobId)) {
      throw new Error(`Duplicate job ID "${job.jobId}".`);
    }
    jobEntries.set(job.jobId, jobValue(job));
  }
  return stringify(
    {
      name,
      on: trigger,
      permissions: { contents: "read" },
      jobs: Object.fromEntries(jobEntries),
    },
    { lineWidth: 0, blockQuote: false },
  );
}
