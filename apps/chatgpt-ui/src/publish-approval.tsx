import { useEffect, useState } from "react";
import { WorkflowDiff } from "./workflow-diff";
import type { PublishPreview, PublishReceipt } from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { parseGitHubUrl } from "./github-url";
import { PublishRunComparison } from "./publish-run-comparison";
import { SandboxDispatchControl } from "./sandbox-controls";
import type { WorkflowTool } from "./workflow-lint";

export type PublishView =
  PublishReceipt | (PublishPreview & { approvalToken: string; diff: string });

export function PublishApproval({
  view,
  confirm,
  openLink,
  readTool,
  openTool,
}: {
  view: PublishView;
  confirm: (approvalToken: string) => void;
  openLink: (url: string) => void;
  readTool?: WorkflowTool;
  openTool?: (name: string, args: Record<string, unknown>) => Promise<void>;
}) {
  const { target } = view;
  const preview = view.kind === "github-publish-preview";
  const dispatch =
    !preview && view.status === "published" ? view.dispatch : undefined;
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

  const safeBranchUrl = !preview ? parseGitHubUrl(view.url) : undefined;

  return (
    <section className="ci-view" aria-label="Sandbox workflow publication">
      <header className="ci-section-title">
        <h2>
          {preview
            ? "Review sandbox publication"
            : "GitHub publication receipt"}
        </h2>
      </header>
      <dl className="approval-details">
        <div>
          <dt>Repository</dt>
          <dd>
            {target.owner}/{target.repo}
          </dd>
        </div>
        <div>
          <dt>Workflow</dt>
          <dd>
            <code>{target.path}</code>
          </dd>
        </div>
        <div>
          <dt>Draft revision</dt>
          <dd>{target.revision}</dd>
        </div>
        <div>
          <dt>Reviewed base</dt>
          <dd>
            <code>{target.baseSha}</code>
          </dd>
        </div>
        <div>
          <dt>New branch</dt>
          <dd>
            <code>{target.branch}</code>
          </dd>
        </div>
      </dl>
      {preview ? (
        <>
          <WorkflowDiff diff={view.diff} />
          {expired && (
            <p className="edit-feedback" role="alert">
              This publication approval expired. Prepare a fresh preview.
            </p>
          )}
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
            {submitted ? "Publishing…" : "Confirm publication"}
          </Button>
        </>
      ) : (
        <>
          <p role="status">
            {view.status === "published"
              ? "GitHub confirmed the new sandbox branch."
              : "GitHub did not confirm the branch. Check the exact branch before retrying."}
          </p>
          <p>
            Commit <code>{view.commitSha}</code>
          </p>
          {safeBranchUrl && (
            <Button
              color="secondary"
              variant="outline"
              size="sm"
              onClick={() => openLink(safeBranchUrl)}
            >
              Open branch on GitHub
            </Button>
          )}
          {dispatch && openTool && (
            <SandboxDispatchControl
              dispatch={dispatch}
              label="Run published workflow…"
              prepare={(inputs) =>
                void openTool("prepare_run_action", {
                  owner: target.owner,
                  repo: target.repo,
                  action: "dispatch",
                  workflowId: dispatch.workflowId,
                  ref: dispatch.ref,
                  publicationApprovalId: view.approvalId,
                  inputs,
                })
              }
            />
          )}
          {readTool && view.status === "published" && (
            <PublishRunComparison
              key={view.approvalId + view.commitSha}
              receipt={view}
              readTool={readTool}
              openLink={openLink}
            />
          )}
        </>
      )}
    </section>
  );
}
