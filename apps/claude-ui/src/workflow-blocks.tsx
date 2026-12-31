import type { WorkflowJob } from "@daggler/workflow";
import { Badge, Button } from "./ui/primitives";

export function WorkflowBlocks({
  jobs,
  selectedJobId,
  onSelect,
}: {
  jobs: WorkflowJob[];
  selectedJobId: string | null;
  onSelect: (jobId: string) => void;
}) {
  if (!jobs.length) {
    return <p className="d-empty">No jobs defined in this workflow.</p>;
  }
  return (
    <ul className="d-blocks" aria-label="Workflow jobs" role="list">
      {jobs.map(({ id, name, runsOn, uses, steps }) => {
        const selected = selectedJobId === id;
        return (
          <li key={id} className="d-block">
            <Button
              variant={selected ? "soft" : "ghost"}
              className="d-block-select"
              aria-pressed={selected}
              onClick={() => onSelect(id)}
            >
              <strong>{name}</strong>
              {name.toLowerCase() !== id.toLowerCase() && <code>{id}</code>}
              <Badge tone="neutral">
                {uses ? "reusable" : (runsOn ?? "job")}
              </Badge>
            </Button>
            {steps.length > 0 && (
              <ol aria-label={`Steps in ${id}`}>
                {steps.map((step, index) => (
                  <li key={`${id}-${index}`}>
                    <span>{step.name}</span>{" "}
                    {step.kind !== "unknown" && <code>{step.kind}</code>}
                  </li>
                ))}
              </ol>
            )}
          </li>
        );
      })}
    </ul>
  );
}
