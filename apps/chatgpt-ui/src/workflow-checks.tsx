import {
  createWorkflowSimulation,
  type SimulationFixture,
  type SimulationJob,
} from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Branch, ShieldCheck } from "@openai/apps-sdk-ui/components/Icon";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useAnchoredPopover } from "./use-anchored-popover";
import type { WorkflowDocument } from "./workflow-document";
import "./workflow-checks.css";

const eventNames = {
  pull_request: "Pull request opened",
  push: "Branch push",
  workflow_dispatch: "Manual dispatch",
};
const states: Record<SimulationJob["state"], string> = {
  eligible: "Eligible",
  conditional: "Conditional",
  failure: "Assumed failure",
  skipped: "Skipped",
};

export function LintStatus({
  document,
  actionlintChecked,
  pending,
  open,
  setOpen,
  children,
}: {
  document: WorkflowDocument;
  actionlintChecked: boolean;
  pending: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  children?: ReactNode;
}) {
  const id = useId();
  const [hovered, setHovered] = useState(false);
  const visible = open || hovered;
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useAnchoredPopover(visible, trigger, panel, 0);
  const { diagnostics, kind } = document.inspection;
  const issues = diagnostics.filter(
    ({ severity }) => severity !== "info",
  ).length;
  const notes = diagnostics.length - issues;
  const status = diagnostics.some(({ severity }) => severity === "error")
    ? "error"
    : issues > 0 || kind === "unsupported"
      ? "warning"
      : "clean";
  return (
    <div
      className="lint-status"
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setOpen(false);
          setHovered(false);
        }
      }}
      onPointerLeave={() => setHovered(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setHovered(false);
          setOpen(false);
          event.currentTarget.querySelector("button")?.focus();
        }
      }}
    >
      <Button
        ref={trigger}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") setHovered(true);
        }}
        color="secondary"
        size="sm"
        variant="ghost"
        data-lint-status={status}
        aria-label="Lint"
        aria-description={
          pending
            ? "Checking…"
            : issues
              ? `${issues} lint ${issues === 1 ? "issue" : "issues"}`
              : kind === "unsupported"
                ? "Lint unavailable"
                : notes
                  ? `${notes} lint ${notes === 1 ? "note" : "notes"}`
                  : actionlintChecked
                    ? "Lint clear"
                    : "Built-in checks clear"
        }
        aria-expanded={visible}
        aria-controls={id}
        onClick={() => {
          setHovered(false);
          setOpen(!open);
        }}
      >
        <ShieldCheck aria-hidden="true" />
        <span aria-live="polite">
          {pending
            ? "Checking…"
            : issues
              ? `${issues} lint ${issues === 1 ? "issue" : "issues"}`
              : kind === "unsupported"
                ? "Lint unavailable"
                : notes
                  ? `${notes} lint ${notes === 1 ? "note" : "notes"}`
                  : actionlintChecked
                    ? "Lint clear"
                    : "Built-in checks clear"}
        </span>
      </Button>
      {visible && (
        <div
          ref={panel}
          id={id}
          popover="manual"
          className="lint-popover anchored-popover"
        >
          <ValidationSummary
            document={document}
            actionlintChecked={actionlintChecked}
          />
          {children}
        </div>
      )}
    </div>
  );
}

export function ValidationSummary({
  document,
  actionlintChecked,
}: {
  document: WorkflowDocument;
  actionlintChecked: boolean;
}) {
  const { diagnostics, jobs, edges, kind } = document.inspection;
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.filter((d) => d.severity === "warning").length;
  const notes = diagnostics.length - errors - warnings;
  return (
    <section className="workflow-check" aria-label="Lint results">
      <header className="check-head">
        <span className="check-icon">
          <ShieldCheck aria-hidden="true" />
        </span>
        <div>
          <p>Lint · Revision {document.revision}</p>
          <h2>
            {kind === "unsupported"
              ? "Unrecognized workflow"
              : errors
                ? `${errors} ${errors === 1 ? "error" : "errors"} to resolve`
                : warnings
                  ? `${warnings} ${warnings === 1 ? "warning" : "warnings"} to review`
                  : notes
                    ? `${notes} lint ${notes === 1 ? "note" : "notes"}`
                    : actionlintChecked
                      ? "No lint issues"
                      : "No built-in lint issues"}
          </h2>
        </div>
      </header>
      <dl className="validation-facts">
        <div>
          <dt>Jobs inspected</dt>
          <dd>{jobs.length}</dd>
        </div>
        <div>
          <dt>Dependencies</dt>
          <dd>{edges.length}</dd>
        </div>
        <div>
          <dt>Steps inspected</dt>
          <dd>{jobs.reduce((count, job) => count + job.steps.length, 0)}</dd>
        </div>
      </dl>
      <p className="check-note">
        Built-in checks inspect YAML, triggers, job definitions, steps, and
        dependencies.
      </p>
    </section>
  );
}

export function WorkflowSimulation({
  document,
  active,
  onValidate,
  onJob,
}: {
  document: WorkflowDocument;
  active: boolean;
  onValidate: () => void;
  onJob: (id: string) => void;
}) {
  const model = useMemo(
    () =>
      active
        ? createWorkflowSimulation(document.source, document.inspection)
        : null,
    [active, document.source, document.inspection],
  );
  const [selectedEvent, setEvent] = useState<SimulationFixture["event"]>();
  const event = selectedEvent ?? model?.defaultEvent ?? "pull_request";
  const [branch, setBranch] = useState("main");
  const [paths, setPaths] = useState("");
  const [failedJob, setFailedJob] = useState("");
  const jobs = document.inspection.jobs;
  const activeFailedJob = jobs.some((job) => job.id === failedJob)
    ? failedJob
    : "";
  const result = useMemo(
    () =>
      model?.evaluate({
        event,
        branch: branch.trim(),
        changedPaths: paths
          .split("\n")
          .map((path) => path.trim())
          .filter(Boolean),
        failedJob: activeFailedJob,
      }),
    [model, event, branch, paths, activeFailedJob],
  );
  return (
    <section
      className="workflow-check simulation"
      aria-label="Event simulation"
    >
      <header className="check-head">
        <span className="check-icon">
          <Branch aria-hidden="true" />
        </span>
        <div>
          <p>Simulated run · Revision {document.revision}</p>
          <h2>Event simulation</h2>
        </div>
      </header>
      {result ? (
        <>
          <div className="simulation-fields">
            <label>
              Event
              <select
                value={event}
                onChange={(e) =>
                  setEvent(e.target.value as SimulationFixture["event"])
                }
              >
                {Object.entries(eventNames).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {event !== "workflow_dispatch" && (
              <label>
                {event === "pull_request" ? "Target branch" : "Branch"}
                <input
                  maxLength={255}
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                />
              </label>
            )}
            <label>
              Assume job failure
              <select
                value={
                  jobs.some((job) => job.id === failedJob) ? failedJob : ""
                }
                onChange={(e) => setFailedJob(e.target.value)}
              >
                <option value="">None</option>
                {jobs.map((job) => (
                  <option key={job.id} value={job.id}>
                    {job.name} ({job.id})
                  </option>
                ))}
              </select>
            </label>
          </div>
          {model?.hasPathFilter(event) && (
            <label className="simulation-paths">
              Changed paths{" "}
              <textarea
                value={paths}
                maxLength={4096}
                rows={2}
                placeholder="One repository-relative path per line"
                onChange={(e) => setPaths(e.target.value)}
              />
            </label>
          )}
          <div
            className="simulation-verdict"
            role="status"
            data-verdict={result.trigger.state}
          >
            <strong>
              {result.trigger.state === "matched"
                ? "Event matched"
                : result.trigger.state === "excluded"
                  ? "Event excluded"
                  : "Event needs more context"}
            </strong>
            <span>{result.trigger.reason}</span>
          </div>
          <ol className="simulation-stages" aria-label="Dependency stages">
            {result.stages.map((stage, index) => (
              <li key={index}>
                <h3>Stage {index + 1}</h3>
                <ul>
                  {stage.map((job) => (
                    <li key={job.id} className="simulation-job">
                      <div>
                        <button
                          type="button"
                          onClick={() => onJob(job.id)}
                          aria-label={`Inspect ${job.name} in graph`}
                        >
                          {job.name}
                        </button>
                        <p>{job.reason}</p>
                      </div>
                      <span data-outcome={job.state}>{states[job.state]}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
          <p className="check-note">
            Simulation does not execute workflow steps. It assumes eligible jobs
            succeed. Matrix expansion, step output, and runtime conditions need
            a runner.
          </p>
        </>
      ) : (
        <div className="simulation-unavailable">
          <p>Resolve lint errors to simulate this workflow.</p>
          <Button color="primary" size="sm" onClick={onValidate}>
            View lint results
          </Button>
        </div>
      )}
    </section>
  );
}
