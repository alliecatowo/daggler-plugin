import {
  hasFailureConclusion,
  type GitHubView,
  type LiveRun,
} from "@daggler/ci-contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@openai/apps-sdk-ui/components/Button";

import { RunRow, RunMeta, RunStatus } from "./atlas/run-row";
import {
  ScopeForm,
  WorkflowBrowser,
  BrowsePages,
  runScopeLabel,
} from "./workflow-browser";
import "./workflow-browser.css";
import { SandboxRunControls } from "./sandbox-controls";
import { CheckList } from "./check-list";
import { LogReader } from "./log-reader";
import type { JobLogSelection } from "./use-workflow-host";
import "./investigation.css";
import {
  RunMonitor,
  type RunMonitorHost,
  type TrackedRun,
} from "./run-monitor";

type GitHubProps = RunMonitorHost & {
  view: GitHubView;
  logReturn?: JobLogSelection;
  canChangeScope: boolean;
  openTool: (
    name: string,
    args: Record<string, unknown>,
    options?: { restoreRuns?: boolean },
  ) => Promise<void>;
  openLink: (url: string) => void;
};

const runFilters = [
  ["All", undefined],
  ["Failed", "failure"],
  ["Running", "in_progress"],
  ["Completed", "completed"],
] as const;

export function GitHubViewer({
  view: selectedView,
  logReturn,
  canChangeScope,
  openTool,
  openLink,
  ...monitorHost
}: GitHubProps) {
  const [tracked, setTracked] = useState<TrackedRun>();
  const logTrigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (logReturn) logTrigger.current?.focus();
  }, [logReturn]);
  const view =
    selectedView.kind === "github-run" &&
    tracked &&
    selectedView.repository.owner.toLowerCase() ===
      tracked.repository.owner.toLowerCase() &&
    selectedView.repository.name.toLowerCase() ===
      tracked.repository.name.toLowerCase() &&
    selectedView.run.id === tracked.run.id &&
    selectedView.run.attempt === tracked.run.attempt &&
    selectedView.run.headSha.toLowerCase() ===
      tracked.run.headSha.toLowerCase() &&
    selectedView.run.updatedAt <= tracked.run.updatedAt
      ? tracked
      : selectedView;
  if (view.kind === "github-workflows")
    return (
      <WorkflowBrowser
        view={view}
        canChangeScope={canChangeScope}
        openTool={openTool}
      />
    );
  if (view.kind === "github-checks")
    return (
      <section className="ci-view" aria-label="Commit checks">
        <header className="ci-section-title">
          <h2>Commit checks</h2>
          <code>{view.headSha.slice(0, 8)}</code>
        </header>
        <CheckList view={view} openLink={openLink} />
      </section>
    );
  if (view.kind === "github-repositories") {
    return (
      <section className="ci-view" aria-label="Connected repositories">
        {view.defaultRepositoryUnavailable && (
          <p role="status" className="text-sm text-secondary">
            Couldn’t open your default repository. Choose a connected
            repository.
          </p>
        )}
        {view.repositories.length > 0 ? (
          <ul className="ci-rows">
            {view.repositories.map(
              ({ id, owner, name, private: isPrivate }) => (
                <li key={id}>
                  <div className="ci-row-name">
                    <strong>
                      {owner}/{name}
                    </strong>
                    <span>{isPrivate ? "Private" : "Public"}</span>
                  </div>
                  <Button
                    disabled={!canChangeScope}
                    color="secondary"
                    variant="soft"
                    size="sm"
                    aria-label={`View runs for ${owner}/${name}`}
                    onClick={() =>
                      void openTool("list_workflow_runs", {
                        owner,
                        repo: name,
                        expectedRepositoryId: id,
                      })
                    }
                  >
                    View runs
                  </Button>
                </li>
              ),
            )}
          </ul>
        ) : (
          <p>
            Install the Daggler GitHub App on a repository you can access, then
            reopen this list.
          </p>
        )}
      </section>
    );
  }

  const { owner, name } = view.repository;
  const repository = { owner, repo: name };

  function openRun(run: LiveRun) {
    void openTool("get_workflow_run", {
      ...repository,
      runId: run.id,
      attempt: run.attempt,
    });
  }

  if (view.kind === "github-runs") {
    const { filters, page, hasNextPage, expectedRepositoryId } = view;
    const list = (page: number, next = filters) =>
      void openTool("list_workflow_runs", {
        ...repository,
        ...next,
        ...(expectedRepositoryId && { expectedRepositoryId }),
        page,
      });
    const scopeLabel = runScopeLabel(filters);
    return (
      <section className="ci-view" aria-label="Workflow runs">
        <header className="ci-section-title">
          <h2>Workflow runs</h2>
          <span>
            {view.total === null
              ? `${view.runs.length} verified on page ${page}`
              : `Showing ${view.runs.length} of ${view.total}`}
          </span>
        </header>
        {scopeLabel && <p className="ci-run-meta">{scopeLabel}</p>}
        {canChangeScope && (
          <>
            <div className="ci-actions">
              <Button
                color="secondary"
                variant="outline"
                size="sm"
                onClick={() =>
                  void openTool("list_repository_workflows", {
                    ...repository,
                    expectedRepositoryId,
                    filters,
                    page: 1,
                  })
                }
              >
                Browse workflows
              </Button>
              <Button
                color="secondary"
                variant="ghost"
                size="sm"
                onClick={() => void openTool("list_repositories", {})}
              >
                Browse repositories
              </Button>
            </div>
            <ScopeForm
              key={JSON.stringify([repository, filters])}
              filters={filters ?? {}}
              onChange={(next) => list(1, next)}
            />
          </>
        )}
        <div
          className="ci-actions"
          role="group"
          aria-label="Filter workflow runs"
        >
          {runFilters.map(([label, status]) => {
            const active = view.filters?.status === status;
            return (
              <Button
                key={label}
                color="secondary"
                variant={active ? "soft" : "ghost"}
                size="sm"
                aria-pressed={active}
                disabled={!canChangeScope && !active}
                onClick={() => {
                  if (!active) list(1, { ...filters, status });
                }}
              >
                {label}
              </Button>
            );
          })}
        </div>
        {view.runs.length ? (
          <ul className="atlas-run-list">
            {view.runs.map((run) => (
              <RunRow key={run.id} run={run} onInspect={() => openRun(run)} />
            ))}
          </ul>
        ) : (
          <p>
            {filters?.pullRequestNumber
              ? `No verified runs for PR #${filters.pullRequestNumber} on this provider page.`
              : "No runs match this request."}
          </p>
        )}
        <BrowsePages
          page={page}
          next={Boolean(hasNextPage)}
          label="Workflow run pages"
          onPage={(p) => list(p)}
        />
      </section>
    );
  }

  const { run } = view;
  const runInput = { ...repository, runId: run.id, attempt: run.attempt };
  function readLog(jobId: number, stepNumber?: number) {
    void openTool("get_job_log", { ...runInput, jobId, stepNumber });
  }

  return (
    <section
      className="ci-view"
      aria-label={view.kind === "github-run" ? "Run details" : "Job log"}
    >
      {view.kind === "github-run" && (
        <RunMonitor
          key={`${owner}/${name}/${run.id}/${run.attempt}/${run.headSha}`}
          owner={owner}
          repo={name}
          run={run}
          onRefresh={setTracked}
          {...monitorHost}
        />
      )}
      {!monitorHost.isPinned && (
        <>
          <header className="ci-section-title">
            <div className="ci-row-name">
              <h2>{view.kind === "github-run" ? run.name : view.job.name}</h2>
              <RunMeta run={run} />
            </div>
            <RunStatus {...(view.kind === "github-run" ? run : view.job)} />
          </header>
          <div className="ci-actions">
            {canChangeScope && view.kind === "github-run" && (
              <Button
                color="secondary"
                variant="ghost"
                size="sm"
                onClick={() =>
                  void openTool("list_workflow_runs", repository, {
                    restoreRuns: true,
                  })
                }
              >
                Run history
              </Button>
            )}
            {view.kind === "github-run" && run.attempt > 1 && (
              <Button
                color="secondary"
                variant="ghost"
                size="sm"
                onClick={() =>
                  void openTool("get_workflow_run", {
                    ...runInput,
                    attempt: run.attempt - 1,
                  })
                }
              >
                Attempt {run.attempt - 1}
              </Button>
            )}
            <Button
              color="secondary"
              variant="outline"
              size="sm"
              onClick={() =>
                openLink(
                  `https://github.com/${owner}/${name}/actions/runs/${run.id}/attempts/${run.attempt}`,
                )
              }
            >
              Open on GitHub
            </Button>
            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              onClick={() => void openTool("open_run_workflow", runInput)}
            >
              Workflow at this commit
            </Button>
            <Button
              color="secondary"
              variant="ghost"
              size="sm"
              onClick={() => void openTool("get_commit_checks", runInput)}
            >
              Commit checks
            </Button>
          </div>
          {view.kind === "github-run" && (
            <SandboxRunControls
              key={[owner, name, run.id, run.attempt].join("/")}
              view={view}
              openTool={openTool}
            />
          )}
          {view.kind === "github-run" ? (
            <>
              <ul className="ci-rows">
                {view.jobs.map((job) => {
                  const restore =
                    logReturn?.jobId === job.id ? logReturn : undefined;
                  const canReadLog =
                    job.status === "completed" && job.conclusion !== "skipped";
                  const failedSteps = job.steps.filter((step) =>
                    hasFailureConclusion(step.conclusion),
                  );
                  const otherSteps = job.steps.filter(
                    (step) =>
                      !hasFailureConclusion(step.conclusion) &&
                      step.status === "completed" &&
                      step.conclusion !== "skipped",
                  );
                  return (
                    <li key={job.id} className="ci-job">
                      <div className="ci-job-heading">
                        <div className="ci-row-name">
                          <strong>{job.name}</strong>
                          <span>
                            {job.steps.length}{" "}
                            {job.steps.length === 1 ? "step" : "steps"}
                          </span>
                        </div>
                        <RunStatus {...job} />
                        {canReadLog && (
                          <Button
                            color="secondary"
                            variant="soft"
                            size="sm"
                            ref={
                              restore && restore.stepNumber === undefined
                                ? logTrigger
                                : undefined
                            }
                            onClick={() => readLog(job.id)}
                          >
                            Job log
                          </Button>
                        )}
                      </div>
                      {canReadLog && failedSteps.length > 0 && (
                        <div className="ci-failed-steps">
                          {failedSteps.map((step) => (
                            <div className="ci-job-heading" key={step.number}>
                              <span className="ci-row-name">{step.name}</span>
                              <Button
                                color="secondary"
                                variant="ghost"
                                size="sm"
                                ref={
                                  restore?.stepNumber === step.number
                                    ? logTrigger
                                    : undefined
                                }
                                aria-label={`Read log for ${step.name}`}
                                onClick={() => readLog(job.id, step.number)}
                              >
                                Step log
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                      {canReadLog && otherSteps.length > 0 && (
                        <details
                          className="step-log-list"
                          open={
                            otherSteps.some(
                              ({ number }) => restore?.stepNumber === number,
                            ) || undefined
                          }
                        >
                          <summary>Step logs ({otherSteps.length})</summary>
                          {otherSteps.map((step) => (
                            <button
                              type="button"
                              key={step.number}
                              ref={
                                restore?.stepNumber === step.number
                                  ? logTrigger
                                  : undefined
                              }
                              onClick={() => readLog(job.id, step.number)}
                            >
                              {step.number}. {step.name}
                              <span>Read log ↗</span>
                            </button>
                          ))}
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
              {view.jobs.length === 0 && (
                <p>GitHub has not returned any jobs for this attempt.</p>
              )}
              {view.jobsTruncated && <p>More jobs are available on GitHub.</p>}
            </>
          ) : (
            <LogReader
              key={[run.id, run.attempt, view.job.id, view.log.stepNumber].join(
                "/",
              )}
              view={view}
            />
          )}
        </>
      )}
    </section>
  );
}
