import {
  hasFailureConclusion,
  type GitHubView,
  type LiveRun,
} from "@daggler/ci-contracts";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { LinkExternalWebsite } from "@openai/apps-sdk-ui/components/Icon";
import { Tooltip } from "@openai/apps-sdk-ui/components/Tooltip";
import {
  AskChatGPTAction,
  failureRepairTarget,
  type AskChatGPT,
} from "./chat-follow-up";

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
import type { GitHubToolOptions, JobLogSelection } from "./use-workflow-host";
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
    options?: GitHubToolOptions,
  ) => Promise<void>;
  openLink: (url: string) => void;
  onAsk?: AskChatGPT;
};

const runFilters = [
  ["All", undefined],
  ["Failed", "failure"],
  ["Running", "in_progress"],
  ["Completed", "completed"],
] as const;

type GitHubJob = Extract<GitHubView, { kind: "github-job-log" }>["job"];

function JobDuration({ job }: { job: GitHubJob }) {
  const { startedAt, completedAt, conclusion, status } = job;
  if (
    !startedAt ||
    !completedAt ||
    status !== "completed" ||
    conclusion === "skipped"
  )
    return null;
  const elapsed = Date.parse(completedAt) - Date.parse(startedAt);
  if (!Number.isFinite(elapsed) || elapsed < 0) return null;
  const total = Math.floor(elapsed / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = [];
  if (hours) parts.push(hours + "h");
  if (minutes) parts.push(minutes + "m");
  if (seconds || !parts.length) parts.push(seconds + "s");
  return (
    <time className="ci-job-duration" dateTime={"PT" + total + "S"}>
      Duration {parts.join(" ")}
    </time>
  );
}

export function GitHubViewer({
  view: selectedView,
  logReturn,
  canChangeScope,
  openTool,
  openLink,
  onAsk,
  ...monitorHost
}: GitHubProps) {
  const [tracked, setTracked] = useState<TrackedRun>();
  const [userStepToggles, setUserStepToggles] = useState<
    Record<number, boolean>
  >({});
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
    Date.parse(selectedView.run.updatedAt) <= Date.parse(tracked.run.updatedAt)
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
        {canChangeScope && (
          <form
            className="repository-search"
            role="search"
            aria-label="Connected repositories"
            onSubmit={(event) => {
              event.preventDefault();
              const value = new FormData(event.currentTarget).get("query");
              const query = typeof value === "string" ? value.trim() : "";
              if (!query && !view.query) return;
              void openTool("list_repositories", query ? { query } : {}, {
                retainPrevious: !view.query,
              });
            }}
          >
            <label>
              Search repositories
              <input
                key={view.query ?? ""}
                name="query"
                type="search"
                placeholder="Owner or repository"
                defaultValue={view.query ?? ""}
                maxLength={160}
              />
            </label>
            <Button type="submit" color="secondary" variant="outline" size="sm">
              Search
            </Button>
            {view.query && (
              <Button
                type="button"
                color="secondary"
                variant="ghost"
                size="sm"
                onClick={() =>
                  void openTool(
                    "list_repositories",
                    {},
                    { retainPrevious: false },
                  )
                }
              >
                Clear search
              </Button>
            )}
          </form>
        )}
        {view.repositories.length > 0 && view.defaultRepositoryUnavailable && (
          <p role="status" className="text-sm text-secondary">
            Couldn’t open your default repository. Choose a connected
            repository.
          </p>
        )}
        {view.repositories.length > 0 && view.query && (
          <p role="status" className="text-sm text-secondary">
            Showing {view.repositories.length} matching{" "}
            {view.repositories.length === 1 ? "repository" : "repositories"}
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
        ) : view.query ? (
          <p role="status">
            No connected repositories match that search. Try owner/repository.
          </p>
        ) : (
          <div>
            <p>
              No connected repositories. Check that the Daggler GitHub App has
              access to the repository you want to open.
            </p>
            {canChangeScope && (
              <Button
                color="secondary"
                variant="outline"
                size="sm"
                onClick={() =>
                  void openTool(
                    "list_repositories",
                    {},
                    { retainPrevious: false },
                  )
                }
              >
                Refresh repositories
              </Button>
            )}
          </div>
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
  const repair = failureRepairTarget(view);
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
              {view.kind === "github-job-log" ? (
                <details className="log-run-details">
                  <summary>
                    {run.branch && <span>{run.branch} · </span>}
                    {run.runNumber ? `Run #${run.runNumber}` : "Run details"}
                    {run.attempt > 1 && ` · Attempt ${run.attempt}`}
                    <JobDuration job={view.job} />
                  </summary>
                  <RunMeta run={run} />
                </details>
              ) : (
                <RunMeta run={run} />
              )}
            </div>
            <RunStatus {...(view.kind === "github-run" ? run : view.job)} />
          </header>
          <div className="ci-actions">
            {repair && onAsk && (
              <>
                <AskChatGPTAction
                  key={repair.prompt}
                  label="Draft fix in ChatGPT"
                  prompt={repair.prompt}
                  onAsk={onAsk}
                  sendImmediately
                />
                {repair.job &&
                  (view.kind !== "github-job-log" ||
                    view.log.stepNumber !== repair.step?.number) && (
                    <span className="log-caption">
                      Repair target · {repair.job.name}
                      {repair.step &&
                        ` / Step ${repair.step.number}: ${repair.step.name}`}
                    </span>
                  )}
              </>
            )}
            {canChangeScope && view.kind === "github-run" && (
              <Button
                color="secondary"
                variant="ghost"
                size="sm"
                onClick={() =>
                  void openTool(
                    "list_workflow_runs",
                    {
                      ...repository,
                      workflowId: run.workflowId,
                      branch: run.branch ?? undefined,
                    },
                    { restoreRuns: true },
                  )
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
            <Tooltip compact content="Open on GitHub">
              <Button
                aria-label="Open on GitHub"
                color="secondary"
                variant="ghost"
                size="sm"
                uniform
                onClick={() => openLink(run.url)}
              >
                <LinkExternalWebsite aria-hidden="true" />
              </Button>
            </Tooltip>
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
                {[...view.jobs]
                  .sort(
                    (first, second) =>
                      Number(hasFailureConclusion(second.conclusion)) -
                      Number(hasFailureConclusion(first.conclusion)),
                  )
                  .map((job) => {
                    const jobUrl = job.url;
                    const restore =
                      logReturn?.jobId === job.id ? logReturn : undefined;
                    const canReadLog =
                      job.status === "completed" &&
                      job.conclusion !== "skipped";
                    const canRerun =
                      view.sandboxControls?.rerun &&
                      job.status === "completed" &&
                      hasFailureConclusion(job.conclusion);
                    const failedSteps = job.steps.filter(({ conclusion }) =>
                      hasFailureConclusion(conclusion),
                    );
                    return (
                      <li key={job.id} className="ci-job">
                        <div className="ci-job-heading">
                          <div className="ci-row-name">
                            <strong>{job.name}</strong>
                            <JobDuration job={job} />
                          </div>
                          <RunStatus {...job} />
                          {canReadLog && (
                            <Button
                              color="secondary"
                              variant="ghost"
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
                          {canRerun && (
                            <Button
                              aria-label={`Review GitHub Actions rerun for ${job.name}`}
                              color="secondary"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                void openTool("prepare_run_action", {
                                  ...runInput,
                                  action: "rerun",
                                  jobId: job.id,
                                })
                              }
                            >
                              Review job rerun
                            </Button>
                          )}
                          {jobUrl && (
                            <Tooltip compact content="Open on GitHub">
                              <Button
                                aria-label={"Open " + job.name + " on GitHub"}
                                color="secondary"
                                variant="ghost"
                                size="sm"
                                uniform
                                onClick={() => openLink(jobUrl)}
                              >
                                <LinkExternalWebsite aria-hidden="true" />
                              </Button>
                            </Tooltip>
                          )}
                        </div>
                        {failedSteps.length > 0 && (
                          <p className="ci-failed-summary">
                            Failed:{" "}
                            {failedSteps.map(({ name }) => name).join(", ")}
                          </p>
                        )}
                        {job.steps.length > 0 && (
                          <details
                            className="step-log-list"
                            open={
                              Object.hasOwn(userStepToggles, job.id)
                                ? userStepToggles[job.id]
                                : failedSteps.length > 0 ||
                                  (restore?.stepNumber != null &&
                                    job.steps.some(
                                      ({ number }) =>
                                        number === restore.stepNumber,
                                    ))
                            }
                            onToggle={(event) => {
                              const nextOpen = event.currentTarget.open;
                              setUserStepToggles((prev) =>
                                prev[job.id] === nextOpen
                                  ? prev
                                  : { ...prev, [job.id]: nextOpen },
                              );
                            }}
                          >
                            <summary>
                              {job.steps.length}{" "}
                              {job.steps.length === 1 ? "step" : "steps"}
                            </summary>
                            <ol
                              className="ci-step-rows"
                              aria-label={`${job.name} steps`}
                            >
                              {job.steps.map((step) => (
                                <li
                                  key={step.number}
                                  className="ci-job-heading"
                                >
                                  <span className="ci-row-name">
                                    {step.number}. {step.name}
                                  </span>
                                  <RunStatus {...step} />
                                  {canReadLog &&
                                    step.status === "completed" &&
                                    step.conclusion !== "skipped" && (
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
                                        onClick={() =>
                                          readLog(job.id, step.number)
                                        }
                                      >
                                        Log
                                      </Button>
                                    )}
                                </li>
                              ))}
                            </ol>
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
