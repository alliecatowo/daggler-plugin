import type { GitHubView, LiveRun } from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";

type GitHubProps = {
  view: GitHubView;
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
      <span>Attempt {run.attempt}</span>
    </span>
  );
}

export function GitHubViewer({ view, openTool, openLink }: GitHubProps) {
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
    return (
      <section className="ci-view" aria-label="Workflow runs">
        <header className="ci-section-title">
          <h2>Workflow runs</h2>
          <span>
            {view.total} {view.total === 1 ? "run" : "runs"}
          </span>
        </header>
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
      </section>
    );
  }

  const { run } = view;
  const runInput = { ...repository, runId: run.id, attempt: run.attempt };

  return (
    <section
      className="ci-view"
      aria-label={view.kind === "github-run" ? "Run details" : "Failed job log"}
    >
      <header className="ci-section-title">
        <div className="ci-row-name">
          <h2>{view.kind === "github-run" ? run.name : view.job.name}</h2>
          <RunMeta run={run} />
        </div>
        <Status {...(view.kind === "github-run" ? run : view.job)} />
      </header>
      <div className="ci-actions">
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
      </div>
      {view.kind === "github-run" ? (
        <>
          <ul className="ci-rows">
            {view.jobs.map((job) => (
              <li key={job.id}>
                <div className="ci-row-name">
                  <strong>{job.name}</strong>
                  <span>
                    {job.steps.length}{" "}
                    {job.steps.length === 1 ? "step" : "steps"}
                  </span>
                </div>
                <Status {...job} />
                {job.conclusion === "failure" && (
                  <Button
                    color="secondary"
                    variant="soft"
                    size="sm"
                    onClick={() =>
                      void openTool("get_failed_job_log", {
                        ...runInput,
                        jobId: job.id,
                      })
                    }
                  >
                    Read log
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {view.jobs.length === 0 && (
            <p>GitHub has not returned any jobs for this attempt.</p>
          )}
          {view.jobsTruncated && <p>More jobs are available on GitHub.</p>}
        </>
      ) : (
        <>
          <header className="ci-section-title">
            <h2>
              {view.log.scope === "step"
                ? `Step ${view.log.stepNumber} log`
                : "Job log"}
            </h2>
            <span>
              {view.log.truncated ? "Redacted excerpt" : "Redacted log"}
            </span>
          </header>
          {view.log.lines.length ? (
            <pre className="ci-log" aria-label="GitHub log lines" tabIndex={0}>
              {view.log.lines.map(({ number, text }) => (
                <span key={number}>
                  <small aria-hidden="true">{number}</small>
                  {text}
                  <br />
                </span>
              ))}
            </pre>
          ) : (
            <p>GitHub returned no log lines for this job.</p>
          )}
        </>
      )}
    </section>
  );
}
