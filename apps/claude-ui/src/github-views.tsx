import {
  preferredLogErrorIndex,
  runDetailsSchema,
  type GitHubView,
} from "@daggler/ci-contracts";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button } from "./ui/primitives";
import {
  parseSafeHttpsUrl,
  type PublishView,
  type RunActionView,
} from "./workflow-document";

function LogReader({
  log,
}: {
  log: Extract<GitHubView, { kind: "github-job-log" }>["log"];
}) {
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLPreElement>(null);
  const errorIndex = useMemo(
    () => preferredLogErrorIndex(log.lines.map((l) => l.text)),
    [log.lines],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return log.lines;
    return log.lines.filter((line) => line.text.toLowerCase().includes(q));
  }, [log.lines, query]);

  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div className="d-row">
        <input
          type="search"
          aria-label="Search log lines"
          placeholder="Filter log lines…"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
        <Badge tone="neutral">
          {filtered.length}/{log.lines.length} lines
        </Badge>
        <Badge tone="info">{log.scope} log</Badge>
        {log.truncated && <Badge tone="warning">Truncated</Badge>}
        {errorIndex >= 0 && (
          <Button
            variant="outline"
            onClick={() => {
              setQuery("");
              const target = containerRef.current?.querySelector<HTMLElement>(
                `[data-line-index="${errorIndex}"]`,
              );
              target?.scrollIntoView({ block: "center" });
              target?.focus();
            }}
          >
            Jump to error
          </Button>
        )}
      </div>
      <pre ref={containerRef} className="d-source" aria-label="Log output">
        {filtered.map((line, i) => {
          const isError = !query.trim() && i === errorIndex;
          return (
            <div
              key={`${line.number}-${i}`}
              data-line-index={i}
              tabIndex={isError ? -1 : undefined}
              className="d-diff-line"
              data-change={isError ? "removed" : undefined}
            >
              <span
                style={{
                  display: "inline-block",
                  minWidth: "4ch",
                  color: "var(--d-text-soft)",
                  marginInlineEnd: 8,
                }}
              >
                {line.number}
              </span>
              {line.text}
            </div>
          );
        })}
      </pre>
    </div>
  );
}

export function GitHubViewPanel({
  view,
  onOpenTool,
  onReadTool,
  onOpenExternal,
  onAskClaude,
}: {
  view: GitHubView;
  onOpenTool: (name: string, args?: Record<string, unknown>) => Promise<void>;
  onReadTool: (
    name: string,
    args?: Record<string, unknown>,
  ) => Promise<CallToolResult>;
  onOpenExternal: (url: string) => void;
  onAskClaude: (prompt: string) => void;
}) {
  const [trackedRun, setTrackedRun] =
    useState<Extract<GitHubView, { kind: "github-run" }>>();

  const activeRun =
    view.kind === "github-run" && view.run.status !== "completed"
      ? view
      : undefined;

  useEffect(() => {
    setTrackedRun(undefined);
    if (!activeRun) return;
    let cancelled = false;
    let timer: number | undefined;
    let delay = 15_000;
    const { repository, run } = activeRun;

    async function poll() {
      if (cancelled || document.visibilityState === "hidden") {
        timer = window.setTimeout(() => void poll(), delay);
        return;
      }
      try {
        const res = await onReadTool("get_workflow_run", {
          owner: repository.owner,
          repo: repository.name,
          runId: run.id,
          attempt: run.attempt,
        });
        const parsed = runDetailsSchema.safeParse(res.structuredContent);
        if (
          !cancelled &&
          !res.isError &&
          parsed.success &&
          parsed.data.run.id === run.id &&
          parsed.data.run.attempt === run.attempt &&
          parsed.data.run.headSha.toLowerCase() === run.headSha.toLowerCase()
        ) {
          setTrackedRun(parsed.data);
          if (parsed.data.run.status === "completed") return;
        }
        delay = 15_000;
      } catch {
        delay = Math.min(60_000, delay * 2);
      }
      if (!cancelled) timer = window.setTimeout(() => void poll(), delay);
    }

    timer = window.setTimeout(() => void poll(), delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeRun, onReadTool]);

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
                  void onOpenTool("list_workflow_runs", {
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
                    void onOpenTool("open_repository_workflow", {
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
                    void onOpenTool("list_workflow_runs", {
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
              void onOpenTool("list_repository_workflows", {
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
                    void onOpenTool("get_workflow_run", {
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
    const shown =
      trackedRun &&
      Date.parse(trackedRun.run.updatedAt) >= Date.parse(view.run.updatedAt)
        ? trackedRun
        : view;
    const safeUrl = shown.run.url
      ? parseSafeHttpsUrl(shown.run.url)
      : undefined;
    return (
      <section className="d-panel" aria-label="Run details">
        <div className="d-row" style={{ justifyContent: "space-between" }}>
          <div>
            <h2 style={{ margin: 0 }}>{shown.run.name}</h2>
            <div style={{ fontSize: 12, color: "var(--d-text-muted)" }}>
              {shown.repository.owner}/{shown.repository.name} · Run{" "}
              {shown.run.id} · Attempt {shown.run.attempt}
            </div>
          </div>
          <div className="d-row">
            <Button
              variant="outline"
              onClick={() =>
                void onOpenTool("open_run_workflow", {
                  owner: shown.repository.owner,
                  repo: shown.repository.name,
                  runId: shown.run.id,
                  attempt: shown.run.attempt,
                })
              }
            >
              Open workflow YAML
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                void onOpenTool("create_run_workflow_draft", {
                  owner: shown.repository.owner,
                  repo: shown.repository.name,
                  runId: shown.run.id,
                  attempt: shown.run.attempt,
                  headSha: shown.run.headSha,
                })
              }
            >
              Create private draft
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                void onOpenTool("get_commit_checks", {
                  owner: shown.repository.owner,
                  repo: shown.repository.name,
                  runId: shown.run.id,
                  attempt: shown.run.attempt,
                })
              }
            >
              Checks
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
          {shown.jobs.map((job) => (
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
                    void onOpenTool("get_job_log", {
                      owner: shown.repository.owner,
                      repo: shown.repository.name,
                      runId: shown.run.id,
                      attempt: shown.run.attempt,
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
                      `Analyze GitHub Actions job "${job.name}" in ${shown.repository.owner}/${shown.repository.name} run ${shown.run.id} attempt ${shown.run.attempt}.`,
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
        <LogReader log={view.log} />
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
  view,
  onConfirm,
  onOpenExternal,
  onCancel,
}: {
  view: RunActionView;
  onConfirm: (approvalToken: string) => Promise<void>;
  onOpenExternal: (url: string) => void;
  onCancel: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);

  if (view.kind === "github-run-action-receipt") {
    const safeUrl = parseSafeHttpsUrl(view.url);
    return (
      <section className="d-panel" aria-label="Run receipt">
        <div className="d-card">
          <div className="d-row" style={{ justifyContent: "space-between" }}>
            <h2 style={{ margin: 0 }}>GitHub Actions run receipt</h2>
            <Badge
              tone={
                view.status === "accepted"
                  ? "success"
                  : view.status === "rejected"
                    ? "failure"
                    : "warning"
              }
            >
              {view.status}
            </Badge>
          </div>
          <p style={{ margin: 0 }}>{view.message}</p>
          <div className="d-row">
            {safeUrl && (
              <Button
                variant="primary"
                onClick={() => onOpenExternal(safeUrl.href)}
              >
                Open on GitHub
              </Button>
            )}
            <Button variant="ghost" onClick={onCancel}>
              Done
            </Button>
          </div>
        </div>
      </section>
    );
  }

  const expired = Date.parse(view.expiresAt) <= Date.now();
  return (
    <section className="d-panel" aria-label="Run approval">
      <div className="d-card">
        <h2 style={{ margin: 0 }}>Review GitHub Actions run</h2>
        <p style={{ margin: 0, color: "var(--d-text-muted)" }}>
          {view.target.owner}/{view.target.repo} · {view.target.action} ·{" "}
          <code className="d-mono">{view.target.ref}</code>
        </p>
        <div className="d-row">
          <Button
            variant="primary"
            disabled={submitting || expired}
            onClick={async () => {
              setSubmitting(true);
              try {
                await onConfirm(view.approvalToken);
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
  view,
  onConfirm,
  onOpenExternal,
  onCancel,
}: {
  view: PublishView;
  onConfirm: (approvalToken: string) => Promise<void>;
  onOpenExternal: (url: string) => void;
  onCancel: () => void;
}) {
  const [submitting, setSubmitting] = useState(false);

  if (view.kind === "github-publish-receipt") {
    const safeUrl = parseSafeHttpsUrl(view.url);
    return (
      <section className="d-panel" aria-label="Publish receipt">
        <div className="d-card">
          <div className="d-row" style={{ justifyContent: "space-between" }}>
            <h2 style={{ margin: 0 }}>Workflow publish receipt</h2>
            <Badge tone={view.status === "published" ? "success" : "warning"}>
              {view.status}
            </Badge>
          </div>
          <p style={{ margin: 0, color: "var(--d-text-muted)" }}>
            {view.target.owner}/{view.target.repo} · {view.target.branch} ·{" "}
            <code className="d-mono">{view.commitSha.slice(0, 8)}</code>
          </p>
          <div className="d-row">
            {safeUrl && (
              <Button
                variant="primary"
                onClick={() => onOpenExternal(safeUrl.href)}
              >
                Open on GitHub
              </Button>
            )}
            <Button variant="ghost" onClick={onCancel}>
              Done
            </Button>
          </div>
        </div>
      </section>
    );
  }

  const expired = Date.parse(view.expiresAt) <= Date.now();
  return (
    <section className="d-panel" aria-label="Publish approval">
      <div className="d-card">
        <h2 style={{ margin: 0 }}>Review workflow publish</h2>
        <p style={{ margin: 0, color: "var(--d-text-muted)" }}>
          {view.target.owner}/{view.target.repo} · {view.target.path} →{" "}
          <code className="d-mono">{view.target.branch}</code>
        </p>
        {view.diff && (
          <pre
            className="d-source"
            style={{
              maxHeight: 240,
              border: "1px solid var(--d-border-subtle)",
              borderRadius: "var(--d-radius-sm)",
            }}
          >
            {view.diff}
          </pre>
        )}
        <div className="d-row">
          <Button
            variant="primary"
            disabled={submitting || expired}
            onClick={async () => {
              setSubmitting(true);
              try {
                await onConfirm(view.approvalToken);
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
