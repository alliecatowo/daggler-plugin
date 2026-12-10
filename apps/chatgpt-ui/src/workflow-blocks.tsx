import type { WorkflowJob } from "@daggler/workflow";
import { Button } from "@openai/apps-sdk-ui/components/Button";

type WorkflowBlocksProps = {
  jobs: WorkflowJob[];
  selectedJobId: string | null;
  onSelect: (jobId: string) => void;
};

export function WorkflowBlocks({
  jobs,
  selectedJobId,
  onSelect,
}: WorkflowBlocksProps) {
  return (
    <ul className="workflow-blocks" aria-label="Workflow jobs" role="list">
      {jobs.map(({ id, name, steps }) => {
        const selected = selectedJobId === id;
        return (
          <li key={id} className="workflow-block">
            <Button
              color="secondary"
              variant={selected ? "soft" : "ghost"}
              size="sm"
              pill={false}
              block
              className="workflow-block-select"
              aria-pressed={selected}
              onClick={() => {
                if (!selected) onSelect(id);
              }}
            >
              <strong>{name}</strong>
              {name.toLowerCase() !== id.toLowerCase() && <code>{id}</code>}
            </Button>
            {steps.length > 0 && (
              <ol aria-label={`Steps in ${id}`}>
                {steps.map((step, index) => (
                  <li key={index}>
                    <span>{step.name}</span>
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
