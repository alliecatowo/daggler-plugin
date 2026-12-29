import type {
  GitHubView,
  PublishPreview,
  RunActionPreview,
} from "@daggler/ci-contracts";
import { useState } from "react";
import { Badge, Button } from "./ui/primitives";
import { parseSafeHttpsUrl } from "./workflow-document";

export function GitHubViewPanel({
  view,
  onCallTool,
  onOpenExternal,
  onAskClaude,
}: {
  view: GitHubView;
  onCallTool: (name: string, args?: Record<string, unknown>) => Promise<void>;
  onOpenExternal: (url: string) => void;
  onAskClaude: (prompt: string) => void;
}) {
  if (view.kind === "github-repositories") {
    return (
      <section className="d-panel" aria-label="GitHub repositories">
        <div className="d-row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>GitHub repositories</h2>
          <Badge tone="neutral">{view.repositories.length} listed</Badge>
        </div>
        <ul className="d-list">
          {view.repositories.map((repo) => (
            <li key={repo.id}>
              <div>
                <strong>
                  {repo.owner}/{repo.name}
                </strong>{" "}
                <Badge tone="neutral">
                  {repo.private ? "Private" : "Public"}
                </Badge>
              </div>
              <Button
                variant="outline"
                onClick={() =>
                  void onCallTool("list_workflow_runs", {
                    owner: repo.owner,
                    repo: repo.name,
                    expectedRepositoryId: repo.id,
                  })
                }
              >
                View runs
              </Button>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  if (view.kind === "github-workflows") {
    return (
      <section className="d-panel" aria-label="Repository workflows">
        <h2 style={{ margin: 0 }}>
          {view.repository.owner}/{view.repository.name} workflows
        </h2>
        <ul className="d-list">
          {view.workflows.map((wf) => (
            <li key={wf.id}>
              <div>
                <strong>{wf.name}</strong>{" "}
                <code className="d-mono" style={{ fontSize: 12 }}>
                  {wf.path}
                </code>
              </div>
              <div className="d-row">
                <Button
                  variant="outline"
                  onClick={() =>
                    void onCallTool("open_repository_workflow", {
                      owner: view.repository.owner,
                      repo: view.repository.name,
                      expectedRepositoryId: view.expectedRepositoryId,
                      workflowId: wf.id,
                    })
                  }
                >
                  Open YAML
                </Button>
                <Button
                  variant="ghost"
                  onClick={() =>
                    void onCallTool("list_workflow_runs", {
                      owner: view.repository.owner,
                      repo: view.repository.name,
                      expectedRepositoryId: view.expectedRepositoryId,
                      workflowId: wf.id,
                    })
                  }
                >
                  Runs
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  if (view.kind === "github-runs") {
    return (
      <section className="d-panel" aria-label="Workflow runs">
        <div className="d-row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0 }}>
            {view.repository.owner}/{view.repository.name} runs
          </h2>
          <Button
            variant="ghost"
            onClick={() =>
              void onCallTool("list_repository_workflows", {
                owner: view.repository.owner,
                repo: view.repository.name,
                expectedRepositoryId: view.expectedRepositoryId,
              })
            }
          >
            Workflows
          </Button>
        </div>
        <ul className="d-list">
          {view.runs.map((run) => {
            const label = (run.conclusion ?? run.status).replaceAll("_", " ");
            const tone =
              run.conclusion === "success"
                ? "success"
                : run.conclusion === "failure"
                  ? "failure"
                  : run.status === "completed"
                    ? "neutral"
                    : "info";
            return (
              <li key={`${run.id}-${run.attempt}`}>
                <div>
                  <strong>{run.name}</strong> <Badge tone={tone}>{label}</Badge>
                  <div style={{ fontSize: 12, color: "var(--d-text-muted)" }}>
                    Run {run.runNumber ?? run.id} · Attempt {run.attempt} ·{" "}
                    <code className="d-mono">{run.headSha.slice(0, 8)}</code>
                  </div>
                </div>
                <Button
                  variant="outline"
                  onClick={() =>
                    void onCallTool("get_workflow_run", {
                      owner: view.repository.owner,
                      repo: view.repository.name,
                      runId: run.id,
                      attempt: run.attempt,
                    })
                  }
                >
                  Inspect
                </Button>
              </li>
            );
          })}
        </ul>
      </section>
    );
  }

  if (view.kind === "github-run") {
    const safeUrl = view.run.url ? parseSafeHttpsUrl(view.run.url) : undefined;
    return (
      <section className="d-panel" aria-label="Run details">
        <div className="d-row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2 style={{ margin: 0 }}>{view.run.name}</h2>
            <div style={{ fontSize: 12, color: "var(--d-text-muted)" }}>
              {view.repository.owner}/{view.repository.name} · Run {view.run.id}{" "}
              · Attempt {view.run.attempt}
            </div>
          </div>
          <div className="d-row">
            <Button
              variant="outline"
              onClick={() =>
                void onCallTool("open_run_workflow", {
                  owner: view.repository.owner,
                  repo: view.repository.name,
                  runId: view.run.id,
                  attempt: view.run.attempt,
                })
              }
            >
              Open workflow YAML
            </Button>
            {safeUrl && (
              <Button
                variant="ghost"
                onClick={() => onOpenExternal(safeUrl.href)}
              >
                Open on GitHub
              </Button>
            )}
          </div>
        </div>
        <ul className="d-list">
          {view.jobs.map((job) => (
            <li key={job.id}>
              <div>
                <strong>{job.name}</strong>{" "}
                <Badge
                  tone={
                    job.conclusion === "success"
                      ? "success"
                      : job.conclusion === "failure"
                        ? "failure"
                        : "neutral"
                  }
                >
                  {(job.conclusion ?? job.status).replaceAll("_", " ")}
                </Badge>
              </div>
              <div className="d-row">
                <Button
                  variant="ghost"
                  onClick={() =>
                    void onCallTool("get_job_log", {
                      owner: view.repository.owner,
                      repo: view.repository.name,
                      runId: view.run.id,
                      attempt: view.run.attempt,
                      jobId: job.id,
                    })
                  }
                >
                  View log
                </Button>
                <Button
                  variant="soft"
                  onClick={() =>
                    onAskClaude(
                      `Analyze GitHub Actions job "${job.name}" in ${view.repository.owner}/${view.repository.name} run ${view.run.id} attempt ${view.run.attempt}.`,
                    )
                  }
                >
                  Ask Claude
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  if (view.kind === "github-job-log") {
    return (
      <section className="d-panel" aria-label="Job log">
        <h2 style={{ margin: 0 }}>{view.job.name} log</h2>
        <pre className="d-source">
          {view.log.lines.map((line) => line.text).join("\n")}
        </pre>
      </section>
    );
  }

  return (
    <section className="d-panel" aria-label="Commit checks">
      <h2 style={{ margin: 0 }}>Commit checks</h2>
      <ul className="d-list">
        {view.checks.map((check) => (
          <li key={check.id}>
            <div>
              <strong>{check.name}</strong>{" "}
              <span style={{ fontSize: 12, color: "var(--d-text-muted)" }}>
                {check.app}
              </span>
            </div>
            <Badge
              tone={
                check.conclusion === "success"
                  ? "success"
                  : check.conclusion === "failure"
                    ? "failure"
                    : "neutral"
              }
            >
              {(check.conclusion ?? check.status).replaceAll("_", " ")}
            </Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RunApprovalPanel({
  preview,
  onConfirm,
  onCancel,
}: {
  preview: RunActionPreview;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const expired = Date.parse(preview.expiresAt) <= Date.now();
  return (
    <section className="d-panel" aria-label="Run approval">
      <div className="d-card">
        <h2 style={{ margin: 0 }}>Review GitHub Actions run</h2>
        <p style={{ margin: 0, color: "var(--d-text-muted)" }}>
          {preview.target.owner}/{preview.target.repo} ·{" "}
          {preview.target.action}
        </p>
        <div className="d-row">
          <Button
            variant="primary"
            disabled={submitting || expired}
            onClick={async () => {
              setSubmitting(true);
              try {
                await onConfirm();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            {expired ? "Approval expired" : "Confirm run"}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </section>
  );
}

export function PublishApprovalPanel({
  preview,
  onConfirm,
  onCancel,
}: {
  preview: PublishPreview;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const expired = Date.parse(preview.expiresAt) <= Date.now();
  return (
    <section className="d-panel" aria-label="Publish approval">
      <div className="d-card">
        <h2 style={{ margin: 0 }}>Review workflow publish</h2>
        <p style={{ margin: 0, color: "var(--d-text-muted)" }}>
          {preview.target.owner}/{preview.target.repo} · {preview.target.path}
        </p>
        <div className="d-row">
          <Button
            variant="primary"
            disabled={submitting || expired}
            onClick={async () => {
              setSubmitting(true);
              try {
                await onConfirm();
              } finally {
                setSubmitting(false);
              }
            }}
          >
            {expired ? "Approval expired" : "Publish draft"}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </section>
  );
}
