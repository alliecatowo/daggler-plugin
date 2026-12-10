import { hasFailureConclusion, type LiveRun } from "@daggler/ci-contracts";
import { ChevronRight } from "@openai/apps-sdk-ui/components/Icon";
import "./atlas.css";

export function RunStatus({
  status,
  conclusion,
}: Pick<LiveRun, "status" | "conclusion">) {
  const value = conclusion ?? status;
  const tone = hasFailureConclusion(conclusion)
    ? "failure"
    : value === "success"
      ? "success"
      : value === "in_progress" || value === "queued"
        ? "pending"
        : "neutral";
  return (
    <span className="atlas-run-status" data-tone={tone}>
      <i aria-hidden="true" />
      {value.replaceAll("_", " ")}
    </span>
  );
}

export function RunMeta({ run }: { run: LiveRun }) {
  return (
    <span className="atlas-run-meta">
      {run.branch && <span>{run.branch}</span>}
      <code>{run.headSha.slice(0, 8)}</code>
      <span>
        Run {run.id} · Attempt {run.attempt}
      </span>
    </span>
  );
}

export function RunRow({
  run,
  onInspect,
}: {
  run: LiveRun;
  onInspect: () => void;
}) {
  return (
    <li className="atlas-run-row">
      <button
        type="button"
        onClick={onInspect}
        aria-label="Inspect"
        aria-description={
          run.name + " · Run " + run.id + " · Attempt " + run.attempt
        }
      >
        <span className="atlas-run-title">
          <strong>{run.name}</strong>
          <RunMeta run={run} />
        </span>
        <RunStatus {...run} />
        <ChevronRight aria-hidden="true" />
      </button>
    </li>
  );
}
