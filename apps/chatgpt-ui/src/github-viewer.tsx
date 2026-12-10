import {
  hasFailureConclusion,
  type GitHubView,
  type LiveRun,
} from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";

import { SandboxRunControls } from "./sandbox-controls";
import { CheckList } from "./check-list";
import { LogReader } from "./log-reader";
import "./investigation.css";

type GitHubProps = {
  view: GitHubView;
  defaultRepositoryUnavailable?: boolean;
  openTool: (name: string, args: Record<string, unknown>) => Promise<void>;
  openLink: (url: string) => void;
};

function Status({
  status,
  conclusion,
}: {
  status: string;
  conclusion: string | null;
}) {
  const result = conclusion ?? status;
  return (
    <span className="ci-status" data-status={result}>
      {result.replaceAll("_", " ")}
    </span>
  );
}

function RunMeta({ run }: { run: LiveRun }) {
  return (
    <span className="ci-run-meta">
      {run.branch && <span>{run.branch}</span>}
      <code>{run.headSha.slice(0, 8)}</code>
      <span>
        Run {run.id} · Attempt {run.attempt}
      </span>
    </span>
  );
}

const runFilters = [
  ["All", undefined],
  ["Failed", "failure"],
  ["Running", "in_progress"],
  ["Completed", "completed"],
] as const;

export function GitHubViewer({
  view,
  defaultRepositoryUnavailable,
  openTool,
  openLink,
}: GitHubProps) {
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
        {defaultRepositoryUnavailable && (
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
                    color="secondary"
                    variant="soft"
                    size="sm"
                    aria-label={`View runs for ${owner}/${name}`}
                    onClick={() =>
                      void openTool("list_workflow_runs", { owner, repo: name })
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
    const fetchRuns = (
      targetPage: number,
      status: NonNullable<typeof filters>["status"],
    ) => {
      void openTool("list_workflow_runs", {
        ...repository,
        ...(filters?.branch && { branch: filters.branch }),
        ...(status && { status }),
        ...(expectedRepositoryId && { expectedRepositoryId }),
        page: targetPage,
      });
    };

    return (
      <section className="ci-view" aria-label="Workflow runs">
        <header className="ci-section-title">
          <h2>Workflow runs</h2>
          <span>
            Showing {view.runs.length} of {view.total}
          </span>
        </header>
        <Button
          color="secondary"
          variant="ghost"
          size="sm"
          onClick={() => void openTool("list_repositories", {})}
        >
          Browse repositories
        </Button>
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
                onClick={() => {
                  if (!active) fetchRuns(1, status);
                }}
              >
                {label}
              </Button>
            );
          })}
        </div>
        {view.runs.length ? (
          <ul className="ci-rows">
            {view.runs.map((run) => (
              <li key={run.id}>
                <div className="ci-row-name">
                  <strong>{run.name}</strong>
                  <RunMeta run={run} />
                </div>
                <Status {...run} />
                <Button
                  color="secondary"
                  variant="soft"
                  size="sm"
                  onClick={() => openRun(run)}
                >
                  Inspect
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p>No runs match this request.</p>
        )}
        {(page > 1 || hasNextPage) && (
          <nav className="ci-actions" aria-label="Workflow run pages">
            <Button
              type="button"
              color="secondary"
              variant="ghost"
              size="sm"
              disabled={page <= 1}
              onClick={() => fetchRuns(page - 1, filters?.status)}
            >
              Previous
            </Button>
            <span aria-current="page">Page {page}</span>
            <Button
              type="button"
              color="secondary"
              variant="ghost"
              size="sm"
              disabled={!hasNextPage}
              onClick={() => fetchRuns(page + 1, filters?.status)}
            >
              Next
            </Button>
          </nav>
        )}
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
      <header className="ci-section-title">
        <div className="ci-row-name">
          <h2>{view.kind === "github-run" ? run.name : view.job.name}</h2>
          <RunMeta run={run} />
        </div>
        <Status {...(view.kind === "github-run" ? run : view.job)} />
      </header>
      <div className="ci-actions">
        {view.kind === "github-run" && (
          <Button
            color="secondary"
            variant="ghost"
            size="sm"
            onClick={() => void openTool("list_workflow_runs", repository)}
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
                    <Status {...job} />
                    {canReadLog && (
                      <Button
                        color="secondary"
                        variant="soft"
                        size="sm"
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
                    <details className="step-log-list">
                      <summary>Step logs ({otherSteps.length})</summary>
                      {otherSteps.map((step) => (
                        <button
                          type="button"
                          key={step.number}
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
    </section>
  );
}
