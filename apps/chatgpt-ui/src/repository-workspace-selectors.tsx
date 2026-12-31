import {
  repositoryBranchesSchema,
  repositoryTagsSchema,
  repositoryPullRequestsSchema,
  runListSchema,
  workflowListSchema,
  type GitHubView,
  type RepositoryBranches,
  type RepositoryTags,
  type RepositoryPullRequests,
} from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useEffect, useState } from "react";
import { BrowsePages } from "./workflow-browser";
import { BranchPicker, type RefKind } from "./branch-picker";
import type { WorkflowTool } from "./workflow-lint";
import type { GitHubToolOptions } from "./use-workflow-host";
import "./repository-workspace-selectors.css";

export type RepositoryWorkspaceContext = {
  owner: string;
  repo: string;
  expectedRepositoryId?: number;
  workflowId?: number;
  path?: string;
  ref?: string;
  runId?: number;
  runNumber?: number;
  attempt?: number;
  pullRequestNumber?: number;
};

type Selector = "file" | "branch" | "pullRequest" | "run";
type Catalog =
  | { kind: "branch"; data: RepositoryBranches }
  | { kind: "tag"; data: RepositoryTags }
  | { kind: "file"; data: Extract<GitHubView, { kind: "github-workflows" }> }
  | { kind: "pullRequest"; data: RepositoryPullRequests }
  | { kind: "run"; data: Extract<GitHubView, { kind: "github-runs" }> };

type Props = {
  context: RepositoryWorkspaceContext;
  readTool: WorkflowTool;
  openTool: (
    name: string,
    args: Record<string, unknown>,
    options?: GitHubToolOptions,
  ) => Promise<void>;
};

const labels = {
  file: "Workflow",
  branch: "Branch",
  pullRequest: "Pull request",
  run: "Run",
};
const names = {
  file: "list_repository_workflows",
  branch: "list_repository_branches",
  tag: "list_repository_tags",
  pullRequest: "list_repository_pull_requests",
  run: "list_workflow_runs",
};

export function RepositoryWorkspaceSelectors({ context, ...actions }: Props) {
  const key = JSON.stringify([
    context.owner,
    context.repo,
    context.expectedRepositoryId,
    context.path,
    context.workflowId,
    context.ref,
    context.runId,
    context.runNumber,
    context.attempt,
    context.pullRequestNumber,
  ]);
  return <RepositorySelectors key={key} context={context} {...actions} />;
}

function RepositorySelectors({ context, readTool, openTool }: Props) {
  const { owner, repo, expectedRepositoryId, workflowId, pullRequestNumber } =
    context;
  const [ref, setRef] = useState(
    context.ref &&
      !context.ref.startsWith("refs/") &&
      !/^[a-f\d]{40}$/i.test(context.ref)
      ? `refs/heads/${context.ref}`
      : context.ref,
  );
  const [menu, setMenu] = useState<Selector>();
  const [refKind, setRefKind] = useState<RefKind>("branches");
  const [page, setPage] = useState(1);
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState(false);
  const branch = ref?.startsWith("refs/heads/")
    ? ref.slice("refs/heads/".length)
    : undefined;
  const tag = ref?.startsWith("refs/tags/")
    ? ref.slice("refs/tags/".length)
    : undefined;

  useEffect(() => {
    if (!menu) return;
    let cancelled = false;
    const args = {
      owner,
      repo,
      expectedRepositoryId,
      page,
      ...(menu === "run" && { workflowId, branch, pullRequestNumber }),
    };
    async function load(kind: Selector | "tag") {
      const result = await readTool(names[kind], args);
      if (result.isError) throw new Error("Repository catalog unavailable");
      switch (kind) {
        case "branch":
          return {
            kind,
            data: repositoryBranchesSchema.parse(result.structuredContent),
          } as const;
        case "tag":
          return {
            kind,
            data: repositoryTagsSchema.parse(result.structuredContent),
          } as const;
        case "file":
          return {
            kind,
            data: workflowListSchema.parse(result.structuredContent),
          } as const;
        case "pullRequest":
          return {
            kind,
            data: repositoryPullRequestsSchema.parse(result.structuredContent),
          } as const;
        case "run":
          return {
            kind,
            data: runListSchema.parse(result.structuredContent),
          } as const;
      }
    }
    void load(menu === "branch" && refKind === "tags" ? "tag" : menu)
      .then((next) => {
        if (cancelled) return;
        const { repository, expectedRepositoryId: returnedId } = next.data;
        if (
          repository.owner.toLowerCase() !== owner.toLowerCase() ||
          repository.name.toLowerCase() !== repo.toLowerCase() ||
          (expectedRepositoryId !== undefined &&
            returnedId !== expectedRepositoryId) ||
          next.data.page !== page
        ) {
          setError(true);
        } else {
          setCatalog(next);
        }
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [
    branch,
    expectedRepositoryId,
    menu,
    owner,
    page,
    pullRequestNumber,
    readTool,
    refKind,
    repo,
    workflowId,
  ]);

  const reset = () => {
    setCatalog(undefined);
    setError(false);
  };
  function openMenu(next: Selector) {
    reset();
    setMenu(menu === next ? undefined : next);
    setPage(1);
  }
  function openWorkflow(id: number) {
    setMenu(undefined);
    void openTool("open_repository_workflow", {
      owner,
      repo,
      expectedRepositoryId:
        catalog?.data.expectedRepositoryId ?? expectedRepositoryId,
      workflowId: id,
      ref,
    });
  }
  function openRun(id: number, attempt: number, headSha: string) {
    setMenu(undefined);
    const runs = catalog?.kind === "run" ? catalog.data : undefined;
    void openTool(
      "get_workflow_run",
      {
        owner,
        repo,
        runId: id,
        attempt,
        expectedRepositoryId:
          runs?.expectedRepositoryId ?? expectedRepositoryId,
        workflowId,
        headSha,
      },
      { runHistory: runs },
    );
  }
  function openPullRequest(number: number | undefined) {
    setMenu(undefined);
    void openTool("list_workflow_runs", {
      owner,
      repo,
      expectedRepositoryId:
        catalog?.data.expectedRepositoryId ?? expectedRepositoryId,
      workflowId,
      branch,
      pullRequestNumber: number,
      page: 1,
    });
  }

  const menuLabel = menu && menu !== "branch" && labels[menu];
  const fileLabel = context.path?.split("/").pop() ?? "Workflows";
  const branchLabel = branch ?? tag ?? ref ?? "Default branch";
  const branchCatalog = catalog?.kind === "branch" ? catalog.data : undefined;
  const tagCatalog = catalog?.kind === "tag" ? catalog.data : undefined;
  const refOptions = branchCatalog
    ? [
        ...(!branchCatalog.defaultBranch ||
        !branchCatalog.branches.some(
          ({ name }) => name === branchCatalog.defaultBranch,
        )
          ? [
              {
                value: "",
                name: branchCatalog.defaultBranch ?? "Default branch",
                default: true,
              },
            ]
          : []),
        ...branchCatalog.branches.map(({ name }) => ({
          value: `refs/heads/${name}`,
          name,
          default: name === branchCatalog.defaultBranch,
        })),
      ]
    : (tagCatalog?.tags ?? []).map(({ name }) => ({
        value: `refs/tags/${name}`,
        name,
      }));
  const selectedRef =
    ref ??
    (branchCatalog?.defaultBranch &&
    branchCatalog.branches.some(
      ({ name }) => name === branchCatalog.defaultBranch,
    )
      ? `refs/heads/${branchCatalog.defaultBranch}`
      : "");
  const pullRequestLabel = pullRequestNumber
    ? `PR #${pullRequestNumber}`
    : "Pull requests";
  const runLabel = context.runId
    ? `Run #${context.runNumber ?? context.runId}${context.attempt && context.attempt > 1 ? ` · Attempt ${context.attempt}` : ""}`
    : "Runs";

  return (
    <section
      className="workspace-selectors"
      aria-label="GitHub workspace selectors"
    >
      <span className="workspace-repository">
        {owner}/{repo}
      </span>
      <div className="workspace-selector-actions">
        <Button
          size="sm"
          color="secondary"
          variant="outline"
          aria-expanded={menu === "file"}
          aria-label={`Workflow: ${fileLabel}`}
          onClick={() => openMenu("file")}
        >
          {fileLabel}
        </Button>
        <BranchPicker
          accessibleName={`Branch: ${branchLabel}`}
          label={branchLabel}
          selected={selectedRef}
          open={menu === "branch"}
          setOpen={(open) => {
            if (open) {
              setRefKind(tag ? "tags" : "branches");
              openMenu("branch");
            } else setMenu(undefined);
          }}
          kind={refKind}
          setKind={(kind) => {
            if (kind === refKind) return;
            reset();
            setPage(1);
            setRefKind(kind);
          }}
          options={refOptions}
          status={
            error
              ? "GitHub could not load this selection."
              : !branchCatalog && !tagCatalog
                ? "Loading from GitHub…"
                : undefined
          }
          select={(value) => setRef(value || undefined)}
          footer={
            catalog && (page > 1 || catalog.data.hasNextPage) ? (
              <BrowsePages
                page={page}
                next={Boolean(catalog.data.hasNextPage)}
                label={`${refKind} pages`}
                onPage={(next) => {
                  reset();
                  setPage(next);
                }}
              />
            ) : undefined
          }
        />
        <Button
          size="sm"
          color="secondary"
          variant="outline"
          aria-expanded={menu === "pullRequest"}
          aria-label={pullRequestLabel}
          onClick={() => openMenu("pullRequest")}
        >
          {pullRequestLabel}
        </Button>
        <Button
          size="sm"
          color="secondary"
          variant="outline"
          aria-expanded={menu === "run"}
          aria-label={`Run: ${runLabel}`}
          disabled={Boolean(tag)}
          title={tag ? "Choose a branch to browse runs" : undefined}
          onClick={() => openMenu("run")}
        >
          {runLabel}
        </Button>
      </div>
      {menuLabel && (
        <div
          className="workspace-selector-panel"
          role="region"
          aria-label={`Choose ${menuLabel.toLowerCase()}`}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setMenu(undefined);
            }
          }}
        >
          <div className="workspace-selector-panel-header">
            <span>{menuLabel}</span>
            <Button
              size="sm"
              color="secondary"
              variant="ghost"
              aria-label={`Close ${menuLabel.toLowerCase()}`}
              onClick={() => setMenu(undefined)}
            >
              Close
            </Button>
          </div>
          {menu === "pullRequest" && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const number = Number(
                  new FormData(event.currentTarget).get("number"),
                );
                if (Number.isSafeInteger(number) && number > 0)
                  openPullRequest(number);
              }}
            >
              <label>
                PR number
                <input
                  name="number"
                  type="number"
                  min={1}
                  max={Number.MAX_SAFE_INTEGER}
                  step={1}
                  required
                />
              </label>
              <Button size="sm" color="primary" type="submit">
                View runs
              </Button>
              {pullRequestNumber && (
                <Button
                  size="sm"
                  color="secondary"
                  type="button"
                  onClick={() => openPullRequest(undefined)}
                >
                  Clear PR filter
                </Button>
              )}
            </form>
          )}
          {error ? (
            <p role="status">
              {menu === "pullRequest"
                ? "GitHub could not list pull requests. Enter a PR number to filter runs."
                : "GitHub could not load this selection. Close it and try again."}
            </p>
          ) : !catalog ? (
            <p role="status">Loading from GitHub…</p>
          ) : (
            <>
              {catalog.kind === "file" &&
                (catalog.data.workflows.length ? (
                  <ul>
                    {catalog.data.workflows.map((file) => (
                      <li key={file.id}>
                        <button
                          type="button"
                          onClick={() => openWorkflow(file.id)}
                        >
                          <strong>{file.name}</strong>
                          <code>{file.path}</code>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No workflows on this page.</p>
                ))}
              {catalog.kind === "pullRequest" &&
                (catalog.data.pullRequests.length ? (
                  <ul>
                    {catalog.data.pullRequests.map(({ number, title }) => (
                      <li key={number}>
                        <button
                          type="button"
                          onClick={() => openPullRequest(number)}
                        >
                          <strong>
                            #{number} · {title}
                          </strong>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No open pull requests on this page.</p>
                ))}
              {catalog.kind === "run" &&
                (catalog.data.runs.length ? (
                  <ul>
                    {catalog.data.runs.map((run) => (
                      <li key={run.id}>
                        <button
                          type="button"
                          onClick={() =>
                            openRun(run.id, run.attempt, run.headSha)
                          }
                        >
                          <strong>
                            Run #{run.runNumber ?? run.id} · Attempt{" "}
                            {run.attempt}
                          </strong>
                          <span>
                            {run.name} ·{" "}
                            {(run.conclusion ?? run.status).replaceAll(
                              "_",
                              " ",
                            )}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No runs matched this scope.</p>
                ))}
              <BrowsePages
                page={page}
                next={Boolean(catalog.data.hasNextPage)}
                label={`${menuLabel} pages`}
                onPage={(next) => {
                  reset();
                  setPage(next);
                }}
              />
            </>
          )}
        </div>
      )}
    </section>
  );
}
