import { useEffect, useState } from "react";
import type { RunActionPreview, RunActionReceipt } from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { parseGitHubUrl } from "./github-url";

export type RunActionView =
  RunActionReceipt | (RunActionPreview & { approvalToken: string });

export function RunApproval({
  view,
  confirm,
  openLink,
}: {
  view: RunActionView;
  confirm: (approvalToken: string) => void;
  openLink: (url: string) => void;
}) {
  const { target } = view;
  const preview = view.kind === "github-run-action-preview";
  const job = target.action === "rerun" ? target.job : undefined;
  const [submitted, setSubmitted] = useState(false);
  const expiresMs = preview ? Date.parse(view.expiresAt) : NaN;
  const [expired, setExpired] = useState(
    () => preview && Number.isFinite(expiresMs) && expiresMs <= Date.now(),
  );

  useEffect(() => {
    setSubmitted(false);
    if (!preview || !Number.isFinite(expiresMs)) {
      setExpired(false);
      return;
    }
    const remaining = expiresMs - Date.now();
    if (remaining <= 0) {
      setExpired(true);
      return;
    }
    setExpired(false);
    const timer = window.setTimeout(() => setExpired(true), remaining);
    return () => window.clearTimeout(timer);
  }, [preview, expiresMs, view]);

  const heading =
    target.action === "rerun"
      ? job
        ? "Rerun failed GitHub Actions job"
        : "Rerun GitHub Actions workflow"
      : target.publicationApprovalId
        ? "Dispatch published sandbox workflow"
        : "Dispatch sandbox workflow";
  const safeReceiptUrl = !preview ? parseGitHubUrl(view.url) : undefined;

  return (
    <section
      className="ci-view"
      aria-label={
        preview
          ? target.action === "rerun"
            ? "Review GitHub Actions rerun"
            : "Approve sandbox action"
          : "GitHub Actions receipt"
      }
    >
      <header className="ci-section-title">
        <h2>{preview ? heading : "GitHub Actions receipt"}</h2>
        {!preview && <span className="ci-status">{view.status}</span>}
      </header>
      <dl className="approval-details">
        <div>
          <dt>Repository</dt>
          <dd>
            {target.owner}/{target.repo}
          </dd>
        </div>
        {!preview && view.runId && view.attempt && (
          <div>
            <dt>Verified run</dt>
            <dd>
              {view.runId} · attempt {view.attempt}
            </dd>
          </div>
        )}
        <div>
          <dt>Workflow ID</dt>
          <dd>{target.workflowId}</dd>
        </div>
        <div>
          <dt>Ref</dt>
          <dd>{target.ref}</dd>
        </div>
        <div>
          <dt>Reviewed commit</dt>
          <dd>
            <code>{target.headSha}</code>
          </dd>
        </div>
        {job && (
          <div>
            <dt>Failed job</dt>
            <dd>
              {job.name} · {job.id}
            </dd>
          </div>
        )}
        {target.action === "rerun" ? (
          <div>
            <dt>Original run</dt>
            <dd>
              {target.runId} · attempt {target.attempt}
            </dd>
          </div>
        ) : (
          Object.entries(target.inputs).map(([input, value]) => (
            <div key={input}>
              <dt>{input}</dt>
              <dd>
                <code>{String(value)}</code>
              </dd>
            </div>
          ))
        )}
      </dl>
      {preview ? (
        <>
          <p className="edit-feedback">
            {expired
              ? "This approval has expired. Prepare a fresh preview."
              : Number.isFinite(expiresMs)
                ? `Approval expires at ${new Date(expiresMs).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. `
                : ""}
            {!expired &&
              (target.action === "rerun"
                ? job
                  ? "GitHub will rerun this job and its dependent jobs at the original commit."
                  : "GitHub will rerun the original commit."
                : "GitHub will dispatch the workflow at the reviewed ref.")}
          </p>
          <div className="ci-actions">
            <Button
              color="primary"
              size="sm"
              disabled={submitted || expired}
              onClick={() => {
                if (submitted || expired) return;
                setSubmitted(true);
                confirm(view.approvalToken);
              }}
            >
              {submitted
                ? "Submitting…"
                : job
                  ? "Confirm job rerun"
                  : target.action === "rerun"
                    ? "Confirm rerun"
                    : "Confirm dispatch"}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p role="status">{view.message}</p>
          {safeReceiptUrl && (
            <div className="ci-actions">
              <Button
                color="secondary"
                variant="outline"
                size="sm"
                onClick={() => openLink(safeReceiptUrl)}
              >
                Open GitHub Actions
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
