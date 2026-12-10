import { hasFailureConclusion, type GitHubView } from "@daggler/ci-contracts";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  Branch,
  ChevronDown,
  Expand,
  FileCode,
  Terminal,
} from "@openai/apps-sdk-ui/components/Icon";
import { useId, useState } from "react";
import { AskChatGPTAction, contextualPrompt } from "./chat-follow-up";
import type { WorkflowDocument } from "./workflow-document";

type CardSummary = {
  title: string;
  metadata: string;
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

function summarizeWorkflow(document: WorkflowDocument): CardSummary {
  const { jobs, diagnostics, kind, name } = document.inspection;
  const errors = diagnostics.filter(({ severity }) => severity === "error");
  const first = errors[0] ?? diagnostics[0];
  const warnings = diagnostics.length - errors.length;
  const evidence =
    document.sourceKind === "example"
      ? "Example · Static analysis"
      : document.sourceKind === "draft"
        ? `Draft revision ${document.revision} · Static analysis`
        : "Static analysis";
  return {
    title: name || "Workflow validation",
    metadata: [document.path, count(jobs.length, "job")]
      .filter(Boolean)
      .join(" · "),
    evidence,
    status: first
      ? {
          label: errors.length
            ? count(errors.length, "error")
            : count(warnings, "warning"),
          tone: errors.length ? "danger" : "warning",
        }
      : undefined,
    detail: first
      ? `${first.message}${first.line ? ` (line ${first.line})` : ""}`
      : kind === "workflow"
        ? "No issues found"
        : undefined,
  };
}

function summarizeGitHub(view: GitHubView): CardSummary {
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
  if (view.kind === "github-runs") {
    return {
      title: repository,
      metadata: count(view.total, "workflow run"),
      evidence: "GitHub Actions",
    };
  }
  const { run } = view;
  const action = view.kind === "github-run" ? run : view.job;
  const failure = hasFailureConclusion(action.conclusion);
  const result = action.conclusion ?? action.status;
  const firstFailedJob =
    view.kind === "github-run"
      ? view.jobs.find(({ conclusion }) => hasFailureConclusion(conclusion))
      : undefined;
  return {
    title: view.kind === "github-run" ? run.name : view.job.name,
    metadata: [repository, `#${run.id}`, `Attempt ${run.attempt}`].join(" · "),
    evidence: "GitHub Actions",
    status: {
      label: result.replaceAll("_", " "),
      tone: failure ? "danger" : result === "success" ? "success" : "secondary",
    },
    detail:
      view.kind === "github-job-log"
        ? `${count(view.log.lines.length, "redacted log line")}${view.log.stepNumber ? ` from step ${view.log.stepNumber}` : ""}`
        : firstFailedJob
          ? `Failed job: ${firstFailedJob.name}`
          : count(view.jobs.length, "job"),
  };
}

function InlineLogEvidence({
  lines,
}: {
  lines: Extract<GitHubView, { kind: "github-job-log" }>["log"]["lines"];
}) {
  const disclosureId = useId();
  const [open, setOpen] = useState(false);
  const recent = [...lines].reverse();
  const line =
    recent.find(({ text }) => text.includes("##[error]")) ??
    recent.find(({ text }) => text.trim());
  if (!line) return null;
  const characters = Array.from(line.text);
  const excerpt =
    characters.length > 128
      ? characters.slice(0, 128).join("") + "…"
      : line.text;

  return (
    <div className="inline-log-evidence">
      <Button
        color="secondary"
        variant="ghost"
        size="sm"
        aria-expanded={open}
        aria-controls={disclosureId}
        onClick={() => setOpen((previous) => !previous)}
      >
        Redacted log excerpt <ChevronDown aria-hidden="true" />
      </Button>
      <div id={disclosureId} hidden={!open}>
        {open && (
          <pre aria-label="Redacted GitHub Actions log evidence">
            <small>Line {line.number}</small>
            <code>{excerpt}</code>
          </pre>
        )}
      </div>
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
  theme: "light" | "dark";
  onOpen: () => Promise<void>;
  onAsk?: (prompt: string) => Promise<string>;
};

export function InlineCard({ result, theme, onOpen, onAsk }: InlineCardProps) {
  const [opening, setOpening] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const summary =
    result.kind === "ready"
      ? summarizeWorkflow(result.document)
      : result.kind === "github"
        ? summarizeGitHub(result.view)
        : undefined;
  const prompt = contextualPrompt(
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

  async function openWorkspace() {
    setOpening(true);
    setOpenFailed(false);
    try {
      await onOpen();
    } catch {
      setOpenFailed(true);
    } finally {
      setOpening(false);
    }
  }

  return (
    <main
      className="inline-card"
      data-theme={theme}
      aria-label="Daggler result"
    >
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
              <Badge className="inline-card-status" color={summary.status.tone}>
                {summary.status.label}
              </Badge>
            )}
          </div>
          <div className="inline-card-identity">
            <h1>{summary.title}</h1>
            <p>{summary.metadata}</p>
          </div>
          {result.kind === "ready" &&
            result.document.inspection.jobs.length > 0 && (
              <ul className="job-preview" aria-label="Workflow jobs">
                {result.document.inspection.jobs.slice(0, 4).map((job) => (
                  <li key={job.id} title={job.name}>
                    <Branch aria-hidden="true" />
                    {job.name}
                  </li>
                ))}
                {result.document.inspection.jobs.length > 4 && (
                  <li>+{result.document.inspection.jobs.length - 4} more</li>
                )}
              </ul>
            )}
          {summary.detail && (
            <p className="inline-card-evidence">{summary.detail}</p>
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
            <Expand aria-hidden="true" /> Open workspace
          </Button>
          {onAsk && prompt && (
            <AskChatGPTAction
              key={prompt}
              prompt={prompt}
              onAsk={onAsk}
              disabled={opening}
            />
          )}
        </div>
      )}
      {openFailed && (
        <p className="inline-card-feedback" role="alert">
          Couldn’t open the workspace.
        </p>
      )}
    </main>
  );
}
