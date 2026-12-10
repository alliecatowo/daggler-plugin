import {
  hasFailureConclusion,
  type GitHubView,
  type RunWorkflowOrigin,
} from "@daggler/ci-contracts";
import {
  workflowJobSourceRanges,
  type WorkflowInspection,
} from "@daggler/workflow";

export type GraphExecution = Extract<GitHubView, { kind: "github-run" }>;
type RunObservation = { status: string; conclusion: string | null };

export type JobEvidence = {
  label: string;
  tone: "success" | "failure" | "pending" | "warning" | "quiet";
  source: "run" | "lint" | "missing";
  rerunJobId?: number;
  steps: Array<{
    name: string;
    outcome: "success" | "failure" | "unknown";
    label: string;
  }>;
};

export function matchingGraphExecution(
  origin: RunWorkflowOrigin | undefined,
  execution: GraphExecution | undefined,
) {
  if (!origin || !execution) return;
  if (
    execution.repository.owner.toLowerCase() === origin.owner.toLowerCase() &&
    execution.repository.name.toLowerCase() === origin.repo.toLowerCase() &&
    execution.run.id === origin.runId &&
    execution.run.attempt === origin.attempt &&
    execution.run.headSha.toLowerCase() === origin.headSha.toLowerCase()
  )
    return execution;
}

export function runBadge(
  observation: RunObservation,
): Pick<JobEvidence, "label" | "tone" | "source"> {
  const source = "run";
  if (observation.status === "in_progress")
    return { label: "Running", tone: "pending", source };
  if (
    ["queued", "pending", "waiting", "requested"].includes(observation.status)
  )
    return { label: "Queued", tone: "pending", source };
  if (observation.status === "completed") {
    if (observation.conclusion === "success")
      return { label: "Passed", tone: "success", source };
    if (observation.conclusion === "cancelled")
      return { label: "Cancelled", tone: "quiet", source };
    if (observation.conclusion === "skipped")
      return { label: "Skipped", tone: "quiet", source };
    if (observation.conclusion === "neutral")
      return { label: "Neutral", tone: "quiet", source };
    if (hasFailureConclusion(observation.conclusion))
      return { label: "Failed", tone: "failure", source };
  }
  return { label: "Unknown", tone: "quiet", source };
}

function uniquelyNamed<T extends { name: string }>(items: readonly T[]) {
  const matches = new Map<string, T | null>();
  for (const item of items)
    matches.set(item.name, matches.has(item.name) ? null : item);
  return matches;
}

function jobLint(
  source: string,
  diagnostics: WorkflowInspection["diagnostics"],
) {
  const rank = { error: 3, warning: 2, info: 1 };
  const severity = new Map<string, keyof typeof rank>();
  if (!diagnostics.some(({ line }) => line)) return severity;
  const ranges = workflowJobSourceRanges(source);
  for (const finding of diagnostics) {
    if (!finding.line) continue;
    const line = finding.line;
    const column = finding.column;
    const matches = ranges.filter(
      ({ start, end }) =>
        line >= start.line &&
        line <= end.line &&
        (column === undefined
          ? line !== end.line || end.col > 1
          : (line !== start.line || column >= start.col) &&
            (line !== end.line || column < end.col)),
    );
    if (matches.length !== 1) continue;
    const { id } = matches[0];
    const previous = severity.get(id);
    if (!previous || rank[finding.severity] > rank[previous])
      severity.set(id, finding.severity);
  }
  return severity;
}

export function projectJobEvidence(
  source: string,
  inspection: WorkflowInspection,
  execution?: GraphExecution,
  hasRunOrigin = false,
): Map<string, JobEvidence> {
  const localLint = jobLint(source, inspection.diagnostics);
  const workflowJobs = uniquelyNamed(inspection.jobs);
  const attemptJobs = uniquelyNamed(
    execution && !execution.jobsTruncated ? execution.jobs : [],
  );
  return new Map(
    inspection.jobs.map((job) => {
      // Provider jobs expose a display name, not the original YAML job ID. Matrix
      // children and duplicate display names cannot safely be assigned here.
      const observedJob =
        workflowJobs.get(job.name) && attemptJobs.get(job.name);
      const severity = localLint.get(job.id);
      const badge = observedJob
        ? runBadge(observedJob)
        : severity
          ? ({
              label: `Lint ${severity}`,
              tone:
                severity === "error"
                  ? "failure"
                  : severity === "warning"
                    ? "warning"
                    : "quiet",
              source: "lint",
            } as const)
          : ({
              label: execution
                ? "Unmapped"
                : hasRunOrigin
                  ? "No result"
                  : "No run",
              tone: "quiet",
              source: "missing",
            } as const);
      const workflowSteps = uniquelyNamed(job.steps);
      const attemptSteps = uniquelyNamed(observedJob?.steps ?? []);
      const steps = job.steps.map<JobEvidence["steps"][number]>(({ name }) => {
        const observed = workflowSteps.get(name) && attemptSteps.get(name);
        const badge = observed && runBadge(observed);
        const outcome =
          badge && (badge.tone === "success" || badge.tone === "failure")
            ? badge.tone
            : "unknown";
        return { name, outcome, label: badge ? badge.label : "No result" };
      });
      const rerunJobId =
        observedJob &&
        execution?.run.status === "completed" &&
        execution.sandboxControls?.rerun &&
        badge.tone === "failure"
          ? observedJob.id
          : undefined;
      return [job.id, { ...badge, steps, rerunJobId }];
    }),
  );
}
