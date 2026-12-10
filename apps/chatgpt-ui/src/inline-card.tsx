import { hasFailureConclusion, type GitHubView } from "@daggler/ci-contracts";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  Chat,
  Expand,
  FileCode,
  Terminal,
} from "@openai/apps-sdk-ui/components/Icon";
import { useState } from "react";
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
  prompt?: string;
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
  let prompt: string | undefined;
  if (document.sourceKind === "draft") {
    prompt = `Review Daggler draft ${document.documentId} at revision ${document.revision}. Explain the static findings and suggest a fix. Keep any proposed change in the draft for review.`;
  } else if (document.sourceKind === "example") {
    prompt =
      "Explain what the Daggler example workflow does and how its job dependencies work.";
  }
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
    prompt,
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
  const jobPrompt =
    view.kind === "github-job-log"
      ? `, job ${view.job.id}${view.log.stepNumber ? `, step ${view.log.stepNumber}` : ""}`
      : "";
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
    prompt: failure
      ? `Investigate the failure in ${repository} GitHub Actions run ${run.id}, attempt ${run.attempt}${jobPrompt}. Read the exact attempt and its redacted logs, then explain the evidence and propose a fix for review.`
      : `Summarize ${repository} GitHub Actions run ${run.id}, attempt ${run.attempt} using GitHub’s recorded results.`,
  };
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
  const [pending, setPending] = useState<"open" | "ask">();
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const summary =
    result.kind === "ready"
      ? summarizeWorkflow(result.document)
      : result.kind === "github"
        ? summarizeGitHub(result.view)
        : undefined;
  const prompt = summary?.prompt;
  const Icon = result.kind === "github" ? Terminal : FileCode;

  async function act(action: "open" | "ask") {
    setPending(action);
    setFeedback(undefined);
    try {
      if (action === "open") await onOpen();
      else if (onAsk && prompt) setFeedback({ text: await onAsk(prompt) });
    } catch {
      setFeedback({
        text:
          action === "open"
            ? "Couldn’t open the workspace."
            : "Couldn’t open a follow-up in chat.",
        error: true,
      });
    } finally {
      setPending(undefined);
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
            <span className="inline-card-icon">
              <Icon aria-hidden="true" />
            </span>
            <div className="inline-card-identity">
              <h1>{summary.title}</h1>
              <p>{summary.metadata}</p>
            </div>
            {summary.status && (
              <Badge className="inline-card-status" color={summary.status.tone}>
                {summary.status.label}
              </Badge>
            )}
          </div>
          {(summary.evidence || summary.detail) && (
            <p className="inline-card-evidence">
              {summary.evidence && <span>{summary.evidence}</span>}
              {summary.evidence && summary.detail && (
                <span aria-hidden="true"> · </span>
              )}
              {summary.detail}
            </p>
          )}
        </>
      )}
      {result.kind !== "loading" && (
        <div className="inline-card-actions">
          <Button
            color="secondary"
            variant="soft"
            size="sm"
            loading={pending === "open"}
            disabled={Boolean(pending)}
            onClick={() => void act("open")}
          >
            <Expand aria-hidden="true" /> Open workspace
          </Button>
          {onAsk && prompt && (
            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              loading={pending === "ask"}
              disabled={Boolean(pending)}
              onClick={() => void act("ask")}
            >
              <Chat aria-hidden="true" /> Ask ChatGPT
            </Button>
          )}
        </div>
      )}
      {feedback && (
        <p
          className="inline-card-feedback"
          role={feedback.error ? "alert" : "status"}
        >
          {feedback.text}
        </p>
      )}
    </main>
  );
}
