import type { WorkflowJob } from "@daggler/workflow";
import {
  Branch,
  Check,
  Code,
  EmptyCircle,
  PlusSm12px,
  Reload,
  Terminal,
  TriangleExclamationErrorWarning,
  X,
} from "@openai/apps-sdk-ui/components/Icon";
import type { ReactNode } from "react";
import "./atlas.css";
import type { JobEvidence } from "../workflow-graph-evidence";

export function StemAction({
  label,
  onActivate,
}: {
  label: string;
  onActivate: () => void;
}) {
  return (
    <button
      type="button"
      className="atlas-stem-action nodrag nopan"
      title={label}
      aria-label={label}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") event.stopPropagation();
      }}
      onClick={(event) => {
        event.stopPropagation();
        onActivate();
      }}
    >
      <PlusSm12px aria-hidden="true" />
    </button>
  );
}

export function JobNodeCard({
  job,
  evidence,
  selected,
  vertical,
  pending,
  onAddDependent,
  onReviewJob,
  children,
}: {
  job: WorkflowJob;
  evidence: JobEvidence;
  selected: boolean;
  vertical?: boolean;
  pending?: boolean;
  onAddDependent?: () => void;
  onReviewJob?: () => void;
  children?: ReactNode;
}) {
  const StatusIcon = {
    success: Check,
    failure: X,
    warning: TriangleExclamationErrorWarning,
    pending: EmptyCircle,
    quiet: EmptyCircle,
  }[evidence.tone];
  const previewSteps = job.steps.slice(0, 2).map((step, index) => ({
    step,
    index,
  }));
  // Keep the first failed step visible if it falls beyond the normal preview.
  const failedIndex = evidence.steps.findIndex(
    ({ outcome }) => outcome === "failure",
  );
  if (failedIndex >= previewSteps.length && job.steps[failedIndex])
    previewSteps.push({ step: job.steps[failedIndex], index: failedIndex });
  const remainingSteps = job.steps.length - previewSteps.length;
  return (
    <div
      className="job-tile atlas-job"
      data-selected={selected}
      data-vertical={vertical}
      data-rerun={Boolean(onReviewJob)}
      data-pending={pending}
    >
      {children}
      <span
        className="atlas-job-status"
        data-source={evidence.source}
        data-tone={evidence.tone}
        role="img"
        aria-label={evidence.label}
        title={
          evidence.label +
          " · " +
          (evidence.source === "run"
            ? "GitHub Actions job outcome"
            : evidence.source === "lint"
              ? "Source lint finding"
              : evidence.label === "Unmapped"
                ? "This attempt does not identify one matching job"
                : evidence.label === "No result"
                  ? "Exact GitHub Actions outcomes are unavailable"
                  : "No GitHub Actions attempt is attached")
        }
      >
        <StatusIcon aria-hidden="true" />
      </span>
      {onReviewJob && (
        <button
          type="button"
          className="atlas-job-rerun nodrag nopan"
          aria-label={`Review rerun of ${job.name}`}
          title={`Review rerun of ${job.name}`}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ")
              event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            onReviewJob();
          }}
        >
          <Reload aria-hidden="true" />
        </button>
      )}
      <div className="atlas-node-heading">
        <Branch aria-hidden="true" />
        <strong title={job.name}>{job.name}</strong>
      </div>
      {!pending && (
        <div className="atlas-node-outline">
          {previewSteps.map(({ step, index }) => {
            const Icon = step.kind === "run" ? Terminal : Code;
            const result = evidence.steps[index];
            const Outcome =
              result?.outcome === "success"
                ? Check
                : result?.outcome === "failure"
                  ? X
                  : undefined;
            return (
              <div key={index}>
                <Icon aria-hidden="true" />
                <span title={step.name}>{step.name}</span>
                {Outcome && result && (
                  <span
                    className="atlas-step-outcome"
                    data-outcome={result.outcome}
                    role="img"
                    aria-label={`${step.name}: ${result.label}`}
                    title={result.label}
                  >
                    <Outcome aria-hidden="true" />
                  </span>
                )}
              </div>
            );
          })}
          {remainingSteps > 0 && (
            <small>
              +{remainingSteps} more {remainingSteps === 1 ? "step" : "steps"}
            </small>
          )}
          {job.steps.length === 0 && (
            <small>{job.runsOn ? "0 steps" : "Reusable workflow"}</small>
          )}
        </div>
      )}
      {onAddDependent && (
        <div className="atlas-outlet" data-vertical={vertical}>
          <StemAction
            label={"Add job after " + job.name}
            onActivate={onAddDependent}
          />
        </div>
      )}
    </div>
  );
}
