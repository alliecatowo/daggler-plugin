import {
  hasFailureConclusion,
  preferredLogErrorIndex,
  type GitHubView,
  type LiveRun,
} from "@daggler/ci-contracts";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  CheckCircle,
  ChevronRight,
  CircleDashed,
  Clock,
  Expand,
  FileCode,
  Terminal,
  XCircle,
} from "@openai/apps-sdk-ui/components/Icon";
import { useState } from "react";
import {
  AskChatGPTAction,
  type AskChatGPT,
  contextualPrompt,
  failureRepairTarget,
} from "./chat-follow-up";
import type { WorkflowDocument } from "./workflow-document";

import "./investigation.css";
import "./run-card.css";
import { runScopeLabel } from "./workflow-browser";
import { CheckList } from "./check-list";

type CardSummary = {
  title: string;
  metadata: string;
  reference?: string;
  evidence?: string;
  detail?: string;
  status?: {
    label: string;
    tone: "danger" | "success" | "secondary" | "warning";
  };
};

function count(value: number, singular: string, plural = `${singular}s`) {
  return `${value} ${value === 1 ? singular : plural}`;
}

type Runs = Extract<GitHubView, { kind: "github-runs" }>;
type Job = Extract<GitHubView, { kind: "github-run" }>["jobs"][number];

function sharedWorkflow({ runs, filters }: Runs) {
  const first = runs[0];
  const id = filters?.workflowId ?? first?.workflowId;
  if (
    id &&
    first?.name &&
    runs.every(
      (run) =>
        (run.workflowId ?? filters?.workflowId) === id &&
        run.name === first.name,
    )
  )
    return first.name;
}

function runLabel(run: LiveRun) {
  return [
    run.runNumber && `Run #${run.runNumber}`,
    run.attempt > 1 && `Attempt ${run.attempt}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function runReference(run: LiveRun) {
  return `${run.name} · Run ID ${run.id} · Attempt ${run.attempt}`;
}

const runDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function RunState({
  status,
  conclusion,
}: Pick<LiveRun, "status" | "conclusion">) {
  const state = conclusion ?? status;
  const [tone, Icon] = hasFailureConclusion(conclusion)
    ? (["failure", XCircle] as const)
    : state === "success"
      ? (["success", CheckCircle] as const)
      : !conclusion && status !== "completed"
        ? (["pending", Clock] as const)
        : (["neutral", CircleDashed] as const);
  const label =
    state === "success"
      ? "Passed"
      : state === "failure"
        ? "Failed"
        : state === "in_progress"
          ? "Running"
          : state.replaceAll("_", " ");
  return (
    <span className="inline-run-state" data-tone={tone}>
      <Icon aria-hidden="true" />
      {label}
    </span>
  );
}

function RunList({
  view,
  opening,
  inspect,
}: {
  view: Runs;
  opening: boolean;
  inspect: (runId: number, attempt: number) => void;
}) {
  const workflow = sharedWorkflow(view);
  return (
    <ul className="inline-runs" aria-label="Recent runs">
      {view.runs.slice(0, 3).map((run) => {
        const exact = runReference(run);
        const date = run.startedAt ?? run.updatedAt;
        const time = Date.parse(date);
        const branch = run.branch === view.filters?.branch ? null : run.branch;
        const label = runLabel(run);
        return (
          <li key={run.id}>
            <button
              type="button"
              disabled={opening}
              title={exact}
              aria-description={exact}
              onClick={() => inspect(run.id, run.attempt)}
            >
              <span className="inline-run-name">
                <strong>
                  {[!workflow && run.name, label, workflow && branch]
                    .filter(Boolean)
                    .join(" · ") || "Run"}
                </strong>
                <small>
                  {!workflow && branch && <span>{branch}</span>}
                  {Number.isFinite(time) && (
                    <time dateTime={date} title={date}>
                      {!run.startedAt && "Updated "}
                      {runDate.format(time)}
                    </time>
                  )}
                </small>
              </span>
              <RunState {...run} />
              <ChevronRight aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function StepPreview({ job }: { job: Job }) {
  const focus = job.steps.findIndex(
    (step) =>
      hasFailureConclusion(step.conclusion) || step.status === "in_progress",
  );
  const start = Math.max(0, focus < 0 ? job.steps.length - 3 : focus - 2);
  return (
    <ol className="inline-run-steps" aria-label={`${job.name} steps`}>
      {job.steps.slice(start, start + 3).map((step) => (
        <li key={step.number}>
          <span className="inline-run-name" title={step.name}>
            {step.number}. {step.name}
          </span>
          <RunState {...step} />
        </li>
      ))}
    </ol>
  );
}

function summarizeWorkflow(document: WorkflowDocument): CardSummary {
  const { jobs, diagnostics, kind } = document.inspection;
  const errors = diagnostics.filter(({ severity }) => severity === "error");
  const warnings = diagnostics.filter(({ severity }) => severity === "warning");
  const info = diagnostics.filter(({ severity }) => severity === "info");
  const first = errors[0] ?? warnings[0] ?? info[0];
  const evidence =
    document.sourceKind === "example"
      ? "Example"
      : document.sourceKind === "draft"
        ? `Draft · r${document.revision}`
        : "Workflow";
  return {
    title: document.path?.split("/").pop() || "Workflow YAML",
    metadata: [
      count(jobs.length, "job"),
      count(
        jobs.reduce((n, job) => n + job.steps.length, 0),
        "step",
      ),
    ]
      .filter(Boolean)
      .join(" · "),
    evidence,
    status: first
      ? {
          label: errors.length
            ? count(errors.length, "error")
            : warnings.length
              ? count(warnings.length, "warning")
              : `${info.length} info`,
          tone: errors.length
            ? "danger"
            : warnings.length
              ? "warning"
              : "secondary",
        }
      : undefined,
    detail: first
      ? `${first.message}${first.line ? ` (line ${first.line})` : ""}`
      : kind === "workflow"
        ? "Lint clean"
        : undefined,
  };
}

function InlineDiagnostics({ document }: { document: WorkflowDocument }) {
  const { diagnostics } = document.inspection;
  if (!diagnostics.length) return null;
  const order = ["error", "warning", "info"] as const;
  const counts = { error: 0, warning: 0, info: 0 };
  for (const { severity } of diagnostics) counts[severity]++;
  const findings = order
    .flatMap((severity) =>
      diagnostics.filter((item) => item.severity === severity),
    )
    .slice(0, 12);
  return (
    <details className="inline-diagnostics" aria-label="Inline diagnostics">
      <summary>
        Diagnostics
        {order.map((severity) => (
          <span key={severity} data-severity={severity}>
            {severity === "info"
              ? `${counts.info} info`
              : count(counts[severity], severity)}
          </span>
        ))}
      </summary>
      <ul>
        {findings.map(({ code, severity, message, line, column }, index) => (
          <li key={`${code}:${index}`}>
            <small data-severity={severity}>
              {severity} · {code}
              {line
                ? ` · Line ${line}${column ? `, column ${column}` : ""}`
                : ""}
            </small>
            <p>{message}</p>
          </li>
        ))}
      </ul>
      {diagnostics.length > findings.length && (
        <p>Explore workflow to see all {diagnostics.length} findings.</p>
      )}
    </details>
  );
}

function summarizeGitHub(view: GitHubView): CardSummary {
  if (view.kind === "github-checks")
    return {
      title: "Commit checks",
      metadata: [
        view.repository.owner + "/" + view.repository.name,
        view.headSha.slice(0, 8),
      ].join(" · "),
      evidence: "GitHub Checks",
    };
  if (view.kind === "github-repositories") {
    return {
      title: "GitHub repositories",
      metadata: count(
        view.repositories.length,
        "connected repository",
        "connected repositories",
      ),
    };
  }
  const repository = `${view.repository.owner}/${view.repository.name}`;
  if (view.kind === "github-workflows")
    return {
      title: repository,
      metadata: count(view.total, "workflow"),
      evidence: "GitHub Actions",
      detail: view.workflows
        .slice(0, 3)
        .map((workflow) => workflow.name)
        .join(" · "),
    };
  if (view.kind === "github-runs") {
    const workflow = sharedWorkflow(view);
    return {
      title: workflow ?? repository,
      metadata: [
        workflow && repository,
        runScopeLabel(
          workflow ? { ...view.filters, workflowId: undefined } : view.filters,
        ),
      ]
        .filter(Boolean)
        .join(" · "),
      evidence: [
        "GitHub Actions",
        view.total === null
          ? `${view.runs.length} verified on page ${view.page}`
          : count(view.total, "run"),
      ].join(" · "),
    };
  }
  const { run } = view;
  const action = view.kind === "github-run" ? run : view.job;
  return {
    title: action.name,
    reference: runReference(run),
    metadata: [repository, run.branch, runLabel(run)]
      .filter(Boolean)
      .join(" · "),
    evidence: "GitHub Actions",
    detail:
      view.kind === "github-job-log"
        ? `${count(view.log.lines.length, "log line")}${view.log.stepNumber ? ` from step ${view.log.stepNumber}` : ""}`
        : view.jobsTruncated
          ? `${view.jobs.length} jobs shown`
          : view.jobs.length
            ? count(view.jobs.length, "job")
            : undefined,
  };
}

function InlineLogEvidence({
  lines,
}: {
  lines: Extract<GitHubView, { kind: "github-job-log" }>["log"]["lines"];
}) {
  const line =
    lines[preferredLogErrorIndex(lines.map(({ text }) => text))] ??
    [...lines].reverse().find(({ text }) => text.trim());
  if (!line) return null;
  const characters = Array.from(line.text);
  const excerpt =
    characters.length > 128
      ? characters.slice(0, 128).join("") + "…"
      : line.text;

  return (
    <div
      className="excerpt-line"
      aria-label="Redacted GitHub Actions log evidence"
    >
      <small>Log excerpt · Line {line.number}</small>
      <code>{excerpt}</code>
    </div>
  );
}

type InlineResult =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; document: WorkflowDocument }
  | { kind: "github"; view: GitHubView };

type InlineCardProps = {
  result: InlineResult;
  openTool: (name: string, args: Record<string, unknown>) => Promise<void>;
  openLink: (url: string) => void;
  onOpen: () => Promise<boolean | void>;
  onAsk?: AskChatGPT;
};

export function InlineCard({
  result,
  onOpen,
  onAsk,
  openTool,
  openLink,
}: InlineCardProps) {
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const summary =
    result.kind === "ready"
      ? summarizeWorkflow(result.document)
      : result.kind === "github"
        ? summarizeGitHub(result.view)
        : undefined;
  const repair = failureRepairTarget(
    result.kind === "github" ? result.view : null,
  );
  const prompt =
    repair?.prompt ??
    contextualPrompt(
      result.kind === "ready" ? result.document : null,
      result.kind === "github" ? result.view : null,
    );
  const Icon = result.kind === "github" ? Terminal : FileCode;
  const log =
    result.kind === "github" &&
    result.view.kind === "github-job-log" &&
    hasFailureConclusion(result.view.job.conclusion)
      ? result.view.log
      : null;

  const github = result.kind === "github" ? result.view : undefined;
  const failedJob =
    github?.kind === "github-run"
      ? github.jobs.find(
          (job) =>
            job.status === "completed" && hasFailureConclusion(job.conclusion),
        )
      : undefined;
  const failedStep = repair?.step;
  const previewJob =
    github?.kind === "github-run"
      ? (failedJob ?? github.jobs.find((job) => job.status === "in_progress"))
      : undefined;
  const rerun = github?.kind === "github-run" && github.sandboxControls?.rerun;
  const actionLabel =
    github?.kind === "github-checks"
      ? "Inspect checks"
      : failedJob
        ? failedStep
          ? "Read failed step"
          : "Read job log"
        : github?.kind === "github-job-log"
          ? "Explore log"
          : github?.kind === "github-run"
            ? "Inspect attempt"
            : github?.kind === "github-runs"
              ? "Explore runs"
              : github?.kind === "github-workflows"
                ? "Browse workflows"
                : github?.kind === "github-repositories"
                  ? "Browse repositories"
                  : result.kind === "error"
                    ? "View details"
                    : result.kind === "ready" &&
                        result.document.sourceKind === "draft"
                      ? "Open draft"
                      : "Explore workflow";
  const askLabel = repair
    ? "Draft fix in ChatGPT"
    : result.kind === "ready" && result.document.sourceKind === "draft"
      ? "Edit in ChatGPT"
      : github
        ? "Summarize attempt"
        : "Explain workflow";

  async function openWorkspace(runId?: number, attempt?: number) {
    if (opening) return;
    setOpening(true);
    setOpenFailed(false);
    try {
      await onOpen();
      if (github?.kind === "github-run" && failedJob) {
        await openTool("get_failed_job_log", {
          owner: github.repository.owner,
          repo: github.repository.name,
          runId: github.run.id,
          attempt: github.run.attempt,
          jobId: failedJob.id,
          ...(failedStep && { stepNumber: failedStep.number }),
        });
      } else if (github?.kind === "github-runs" && runId && attempt) {
        await openTool("get_workflow_run", {
          owner: github.repository.owner,
          repo: github.repository.name,
          runId,
          attempt,
        });
      }
    } catch {
      setOpenFailed(true);
    } finally {
      setOpening(false);
    }
  }

  return (
    <main className="inline-card" aria-label="Daggler result">
      {result.kind === "loading" && <p role="status">Opening Daggler…</p>}
      {result.kind === "error" && <p role="alert">{result.message}</p>}
      {summary && (
        <>
          <div className="inline-card-heading">
            <span className="inline-source">
              <Icon aria-hidden="true" />
              {summary.evidence ?? "GitHub"}
            </span>
            {summary.status && (
              <Badge
                className="inline-card-status"
                color={summary.status.tone}
                data-tone={summary.status.tone}
              >
                {summary.status.label}
              </Badge>
            )}
            {github?.kind === "github-run" && <RunState {...github.run} />}
            {github?.kind === "github-job-log" && <RunState {...github.job} />}
          </div>
          <div className="inline-card-identity">
            <h1>{summary.title}</h1>
            {summary.metadata && (
              <p title={summary.reference} aria-description={summary.reference}>
                {summary.metadata}
              </p>
            )}
          </div>
          {github?.kind === "github-checks" && (
            <CheckList view={github} limit={3} openLink={openLink} />
          )}
          {github?.kind === "github-runs" && github.runs.length > 0 && (
            <RunList view={github} opening={opening} inspect={openWorkspace} />
          )}
          {previewJob ? (
            <div className="inline-run-preview">
              <strong>{previewJob.name}</strong>
              {previewJob.steps.length > 0 && <StepPreview job={previewJob} />}
            </div>
          ) : (
            repair?.job && (
              <div className="failed-step-row">
                <small>
                  {failedStep
                    ? `Failed step ${failedStep.number}`
                    : "Failed job"}
                </small>
                {failedStep && <strong>{failedStep.name}</strong>}
              </div>
            )
          )}
          {summary.detail && !failedStep && !previewJob && (
            <p className="inline-card-evidence">{summary.detail}</p>
          )}
          {result.kind === "ready" && (
            <InlineDiagnostics document={result.document} />
          )}
        </>
      )}
      {log && <InlineLogEvidence lines={log.lines} />}
      {result.kind !== "loading" && (
        <div className="inline-card-actions">
          <Button
            color="primary"
            variant="solid"
            size="sm"
            loading={opening}
            disabled={opening}
            onClick={() => void openWorkspace()}
          >
            <Expand aria-hidden="true" /> {actionLabel}
          </Button>
          {onAsk && prompt && (
            <AskChatGPTAction
              label={askLabel}
              key={prompt}
              prompt={prompt}
              onAsk={onAsk}
              disabled={opening}
              sendImmediately={Boolean(repair)}
            />
          )}
          {rerun && github?.kind === "github-run" && (
            <Button
              size="sm"
              color="secondary"
              variant="ghost"
              disabled={opening}
              onClick={() =>
                void openTool("prepare_run_action", {
                  action: "rerun",
                  owner: github.repository.owner,
                  repo: github.repository.name,
                  runId: github.run.id,
                  attempt: github.run.attempt,
                })
              }
            >
              Review rerun
            </Button>
          )}
        </div>
      )}
      {openFailed && (
        <p className="inline-card-feedback" role="alert">
          Couldn’t open this selection.
        </p>
      )}
    </main>
  );
}
