import type { WorkflowJob } from "@daggler/workflow";
import {
  Branch,
  Code,
  PlusSm12px,
  Terminal,
} from "@openai/apps-sdk-ui/components/Icon";
import type { ReactNode } from "react";
import "./atlas.css";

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
  selected,
  vertical,
  onAddDependent,
  children,
}: {
  job: WorkflowJob;
  selected: boolean;
  vertical?: boolean;
  onAddDependent?: () => void;
  children?: ReactNode;
}) {
  return (
    <div
      className="job-tile atlas-job"
      data-selected={selected}
      data-vertical={vertical}
    >
      {children}
      <div className="atlas-node-heading">
        <Branch aria-hidden="true" />
        <strong title={job.name}>{job.name}</strong>
      </div>
      <code className="atlas-node-path" title={"jobs." + job.id}>
        jobs.{job.id}
      </code>
      <div className="atlas-node-outline">
        {job.steps.slice(0, 2).map((step, index) => {
          const Icon = step.kind === "run" ? Terminal : Code;
          return (
            <div key={index}>
              <Icon aria-hidden="true" />
              <span title={step.name}>{step.name}</span>
            </div>
          );
        })}
        {job.steps.length > 2 && (
          <small>
            +{job.steps.length - 2} more{" "}
            {job.steps.length === 3 ? "step" : "steps"}
          </small>
        )}
        {job.steps.length === 0 && (
          <small>{job.runsOn ? "0 steps" : "Reusable workflow"}</small>
        )}
      </div>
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
