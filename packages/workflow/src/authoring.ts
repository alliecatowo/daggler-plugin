import { stringify } from "yaml";
import type { WorkflowEditCommand, WorkflowEditStep } from "./edits.ts";

export type JobDefinition = Omit<
  Extract<WorkflowEditCommand, { type: "job.add" }>,
  "insertBetween"
>;

export function stepValue(step: WorkflowEditStep) {
  const name = step.name ? { name: step.name } : {};
  return step.type === "run"
    ? { ...name, run: step.run }
    : { ...name, uses: step.uses, ...(step.with && { with: step.with }) };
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
  return stringify(
    {
      name,
      on: trigger,
      permissions: { contents: "read" },
      jobs: Object.fromEntries(jobs.map((job) => [job.jobId, jobValue(job)])),
    },
    { lineWidth: 0 },
  );
}
