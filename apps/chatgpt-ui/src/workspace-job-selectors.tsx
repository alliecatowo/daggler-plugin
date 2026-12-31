import {
  runDetailsSchema,
  runListSchema,
  type LiveRun,
  type RepositoryWorkflowOrigin,
  type RunWorkflowOrigin,
} from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  Check,
  ChevronDown,
  Clock,
  EmptyCircle,
  Reload,
  TriangleExclamationErrorWarning,
  X,
} from "@openai/apps-sdk-ui/components/Icon";
import type { WorkflowJob } from "@daggler/workflow";
import { useEffect, useId, useRef, useState } from "react";
import { useAnchoredPopover } from "./use-anchored-popover";
import { runBadge, type JobEvidence } from "./workflow-graph-evidence";
import type { WorkflowTool } from "./workflow-lint";

type HistoryScope = RunWorkflowOrigin | RepositoryWorkflowOrigin;
type History =
  | { kind: "attempts"; latest: LiveRun }
  | { kind: "runs"; runs: LiveRun[] }
  | { kind: "error" };

const maxRunAttempts = 51; // GitHub allows 50 reruns after the initial attempt.

async function readHistory(
  scope: HistoryScope,
  readTool: WorkflowTool,
): Promise<History> {
  const { owner, repo } = scope;
  if ("runId" in scope) {
    const result = await readTool("get_workflow_run", {
      owner,
      repo,
      runId: scope.runId,
    });
    const parsed = runDetailsSchema.safeParse(result.structuredContent);
    if (
      !result.isError &&
      parsed.success &&
      parsed.data.run.id === scope.runId &&
      parsed.data.run.attempt >= scope.attempt &&
      parsed.data.repository.owner.toLowerCase() === owner.toLowerCase() &&
      parsed.data.repository.name.toLowerCase() === repo.toLowerCase()
    )
      return { kind: "attempts", latest: parsed.data.run };
  } else {
    const result = await readTool("list_workflow_runs", {
      owner,
      repo,
      expectedRepositoryId: scope.expectedRepositoryId,
      workflowId: scope.workflowId,
      ...(scope.ref.startsWith("refs/heads/") && {
        branch: scope.ref.slice("refs/heads/".length),
      }),
    });
    const parsed = runListSchema.safeParse(result.structuredContent);
    if (
      !result.isError &&
      parsed.success &&
      parsed.data.expectedRepositoryId === scope.expectedRepositoryId
    )
      return { kind: "runs", runs: parsed.data.runs };
  }
  return { kind: "error" };
}

function RunOutcome({ run }: { run: LiveRun }) {
  const { tone, label } = runBadge(run);
  const Status =
    tone === "success"
      ? Check
      : tone === "failure"
        ? X
        : run.conclusion === "cancelled"
          ? TriangleExclamationErrorWarning
          : tone === "pending"
            ? Clock
            : EmptyCircle;
  return (
    <small data-tone={tone}>
      <Status aria-hidden="true" />
      {label}
    </small>
  );
}

type JobSelectorProps = {
  jobs: WorkflowJob[];
  evidence: ReadonlyMap<string, JobEvidence>;
  scope?: HistoryScope;
  run?: LiveRun;
  readTool: WorkflowTool;
  openTool: (name: string, args: Record<string, unknown>) => Promise<void>;
  reviewRun?: () => void;
  reviewJob?: (id: number) => void;
};

export function WorkspaceJobSelectors({
  jobs,
  evidence,
  scope,
  run,
  readTool,
  openTool,
  reviewRun,
  reviewJob,
}: JobSelectorProps) {
  const [menu, setMenu] = useState<"rerun" | "jobs">();
  const [history, setHistory] = useState<History>();
  const activeMenuRef = useRef<"rerun" | "jobs" | undefined>(undefined);
  const group = useRef<HTMLDivElement>(null);
  const rerunTrigger = useRef<HTMLButtonElement>(null);
  const jobsTrigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const id = useId();
  const scopeKey = scope
    ? "runId" in scope
      ? `run:${scope.owner}/${scope.repo}:${scope.runId}:${scope.attempt}`
      : `repo:${scope.owner}/${scope.repo}:${scope.expectedRepositoryId}:${scope.workflowId}:${scope.ref}`
    : "";
  useEffect(() => {
    setHistory(undefined);
  }, [scopeKey]);
  useEffect(() => {
    activeMenuRef.current = menu;
  }, [menu]);
  const attemptScope = scope && "runId" in scope ? scope : undefined;
  const latest = history?.kind === "attempts" ? history.latest : undefined;
  const lastAttempt = latest?.attempt ?? attemptScope?.attempt ?? 0;
  const attempts = Array.from(
    { length: Math.min(lastAttempt, maxRunAttempts) },
    (_, index) => lastAttempt - index,
  );
  const rerunJobs = reviewJob
    ? jobs.filter(({ id }) => evidence.get(id)?.rerunJobId !== undefined)
    : [];
  const canRerun = Boolean(reviewRun) || rerunJobs.length > 0;
  useAnchoredPopover(
    Boolean(menu),
    menu === "rerun" ? rerunTrigger : jobsTrigger,
    popover,
  );
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !group.current?.contains(event.target)
      )
        setMenu(undefined);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [menu]);

  useEffect(() => {
    if (menu !== "jobs" || !scope) return;
    let current = true;
    void readHistory(scope, readTool).then(
      (result) => {
        if (current) setHistory(result);
      },
      () => {
        if (current) setHistory({ kind: "error" });
      },
    );
    return () => {
      current = false;
    };
  }, [menu, scope, readTool]);

  function choose(action: () => void) {
    (activeMenuRef.current === "rerun"
      ? rerunTrigger
      : jobsTrigger
    ).current?.focus();
    setMenu(undefined);
    action();
  }

  function openRun(runId: number, attempt: number) {
    if (scope)
      choose(
        () =>
          void openTool("open_run_workflow", {
            owner: scope.owner,
            repo: scope.repo,
            runId,
            attempt,
          }),
      );
  }

  return (
    <div
      className="workspace-job-selectors"
      ref={group}
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setMenu(undefined);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && menu) choose(() => {});
      }}
    >
      {canRerun && (
        <Button
          ref={rerunTrigger}
          size="sm"
          color="secondary"
          variant="outline"
          aria-expanded={menu === "rerun"}
          aria-controls={menu === "rerun" ? id : undefined}
          onClick={() => setMenu(menu === "rerun" ? undefined : "rerun")}
        >
          <Reload aria-hidden="true" /> Re-run jobs{" "}
          <ChevronDown aria-hidden="true" />
        </Button>
      )}
      <Button
        ref={jobsTrigger}
        size="sm"
        color="secondary"
        variant="outline"
        aria-expanded={menu === "jobs"}
        aria-controls={menu === "jobs" ? id : undefined}
        onClick={() => {
          if (menu !== "jobs") setHistory(undefined);
          setMenu(menu === "jobs" ? undefined : "jobs");
        }}
      >
        <Clock aria-hidden="true" />{" "}
        <span>
          {attemptScope ? `Attempt #${attemptScope.attempt}` : "Jobs"}
        </span>{" "}
        <ChevronDown aria-hidden="true" />
      </Button>
      {menu === "rerun" && canRerun && (
        <div
          ref={popover}
          popover="manual"
          className="destination-popover workspace-jobs-popover anchored-popover"
          id={id}
          role="group"
          aria-label="Re-run jobs"
        >
          {reviewRun && (
            <button type="button" onClick={() => choose(reviewRun)}>
              <strong>Re-run all jobs</strong>
              <small>Review attempt #{run?.attempt} before confirming</small>
            </button>
          )}
          {rerunJobs.map((job) => (
            <button
              type="button"
              key={job.id}
              onClick={() => {
                const jobId = evidence.get(job.id)?.rerunJobId;
                if (jobId !== undefined && reviewJob)
                  choose(() => reviewJob(jobId));
              }}
            >
              <strong>Re-run {job.name}</strong>
              <small>Review this failed job and its downstream jobs</small>
            </button>
          ))}
        </div>
      )}
      {menu === "jobs" && (
        <div
          ref={popover}
          popover="manual"
          className="destination-popover workspace-jobs-popover anchored-popover"
          id={id}
          role="group"
          aria-label={attemptScope ? "Run attempts" : "Workflow run history"}
        >
          {scope && !history && <p role="status">Loading execution history…</p>}
          {history?.kind === "error" && (
            <p role="status">
              Couldn’t load execution history. Reopen Jobs to try again.
            </p>
          )}
          {attemptScope &&
            attempts.map((attempt) => {
              const current = attemptScope.attempt === attempt;
              const outcome =
                attempt === latest?.attempt
                  ? latest
                  : attempt === run?.attempt
                    ? run
                    : undefined;
              return (
                <button
                  key={attempt}
                  type="button"
                  aria-pressed={current}
                  onClick={() =>
                    current
                      ? choose(() => {})
                      : openRun(attemptScope.runId, attempt)
                  }
                >
                  <strong>
                    {attempt === latest?.attempt ? "Latest attempt" : "Attempt"}{" "}
                    #{attempt}
                  </strong>
                  {outcome && <RunOutcome run={outcome} />}
                </button>
              );
            })}
          {history?.kind === "runs" &&
            history.runs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => openRun(item.id, item.attempt)}
              >
                <strong>Run #{item.runNumber ?? item.id}</strong>
                <RunOutcome run={item} />
              </button>
            ))}
          {(!scope ||
            (history?.kind === "runs" && history.runs.length === 0)) && (
            <p>No recorded runs for this workflow.</p>
          )}
        </div>
      )}
    </div>
  );
}
