import { hasFailureConclusion, type GitHubView } from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Chat } from "@openai/apps-sdk-ui/components/Icon";
import { Tooltip } from "@openai/apps-sdk-ui/components/Tooltip";
import { useState } from "react";
import type { WorkflowDocument } from "./workflow-document";

export function contextualPrompt(
  document?: WorkflowDocument | null,
  github?: GitHubView | null,
) {
  if (document?.sourceKind === "draft") {
    return `Review Daggler draft ${document.documentId} at revision ${document.revision}. Explain the static findings and suggest a fix. Keep any proposed change in the draft for review.`;
  }
  if (document?.sourceKind === "example") {
    return "Explain what the Daggler example workflow does and how its job dependencies work.";
  }
  if (github?.kind !== "github-run" && github?.kind !== "github-job-log")
    return;
  const { repository, run } = github;
  const target = `${repository.owner}/${repository.name} GitHub Actions run ${run.id}, attempt ${run.attempt}`;
  const action = github.kind === "github-run" ? run : github.job;
  if (!hasFailureConclusion(action.conclusion)) {
    return `Summarize ${target} using GitHub’s recorded results.`;
  }
  const scope =
    github.kind === "github-job-log"
      ? `, job ${github.job.id}${github.log.stepNumber ? `, step ${github.log.stepNumber}` : ""}`
      : "";
  return `Investigate the failure in ${target}${scope}. Read the exact attempt and its redacted logs, then explain the evidence and propose a fix for review.`;
}

export function AskChatGPTAction({
  prompt,
  onAsk,
  label = "Ask ChatGPT",
  iconOnly = false,
  disabled = false,
}: {
  prompt: string;
  onAsk: (prompt: string) => Promise<string>;
  label?: string;
  iconOnly?: boolean;
  disabled?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();

  async function ask() {
    if (pending || disabled) return;
    setPending(true);
    setFeedback(undefined);
    try {
      setFeedback({ text: await onAsk(prompt) });
    } catch {
      setFeedback({ text: "Couldn’t open a follow-up in chat.", error: true });
    } finally {
      setPending(false);
    }
  }

  const button = (
    <Button
      color="secondary"
      variant="ghost"
      size="sm"
      uniform={iconOnly}
      aria-label={label}
      loading={pending}
      inert={false}
      disabled={disabled}
      aria-disabled={disabled || pending}
      aria-busy={pending}
      onClick={() => void ask()}
    >
      <Chat aria-hidden="true" />
      {!iconOnly && label}
    </Button>
  );
  return (
    <>
      {iconOnly ? (
        <Tooltip compact content={label} side="bottom">
          {button}
        </Tooltip>
      ) : (
        button
      )}
      {feedback && (
        <p
          className={
            iconOnly ? "workspace-chat-feedback" : "inline-card-feedback"
          }
          role={feedback.error ? "alert" : "status"}
        >
          {feedback.text}
        </p>
      )}
    </>
  );
}
