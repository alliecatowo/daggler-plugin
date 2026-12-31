import { type GitHubView, type RunFilters } from "@daggler/ci-contracts";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { FileCode, ChevronRight } from "@openai/apps-sdk-ui/components/Icon";
import { useEffect, useState } from "react";

export function runScopeLabel(filters?: RunFilters) {
  return [
    filters?.workflowId && `Workflow #${filters.workflowId}`,
    filters?.pullRequestNumber && `PR #${filters.pullRequestNumber}`,
    filters?.branch,
    filters?.status?.replaceAll("_", " "),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function ScopeForm({
  filters,
  onChange,
}: {
  filters: RunFilters;
  onChange: (filters: RunFilters) => void;
}) {
  const [branch, setBranch] = useState(filters.branch ?? "");
  const [pr, setPr] = useState(filters.pullRequestNumber?.toString() ?? "");
  useEffect(() => {
    setBranch(filters.branch ?? "");
    setPr(filters.pullRequestNumber?.toString() ?? "");
  }, [filters.branch, filters.pullRequestNumber]);
  return (
    <details className="browse-scope">
      <summary>Change run scope</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const parsedPr = pr.trim() ? Number(pr.trim()) : undefined;
          if (
            parsedPr !== undefined &&
            (!Number.isSafeInteger(parsedPr) || parsedPr <= 0)
          )
            return;
          onChange({
            ...filters,
            branch: branch.trim() || undefined,
            pullRequestNumber: parsedPr,
          });
        }}
      >
        <label>
          Branch
          <input
            value={branch}
            maxLength={255}
            onChange={(e) => setBranch(e.currentTarget.value)}
            placeholder="All branches"
          />
        </label>
        <label>
          Pull request
          <input
            type="number"
            min={1}
            max={Number.MAX_SAFE_INTEGER}
            step={1}
            value={pr}
            onChange={(e) => setPr(e.currentTarget.value)}
            placeholder="All pull requests"
          />
        </label>
        <Button size="sm" color="primary" type="submit">
          Apply filters
        </Button>
      </form>
    </details>
  );
}
export function BrowsePages({
  page,
  next,
  onPage,
  label,
}: {
  page: number;
  next: boolean;
  onPage: (page: number) => void;
  label: string;
}) {
  if (page <= 1 && !next) return null;
  return (
    <nav className="ci-actions" aria-label={label}>
      <Button
        size="sm"
        variant="ghost"
        color="secondary"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        Previous
      </Button>
      <span aria-current="page">Page {page}</span>
      <Button
        size="sm"
        variant="ghost"
        color="secondary"
        disabled={!next}
        onClick={() => onPage(page + 1)}
      >
        Next
      </Button>
    </nav>
  );
}

export function WorkflowBrowser({
  view,
  openTool,
  canChangeScope,
}: {
  view: Extract<GitHubView, { kind: "github-workflows" }>;
  openTool: (name: string, args: Record<string, unknown>) => Promise<void>;
  canChangeScope: boolean;
}) {
  const { repository, expectedRepositoryId, filters } = view;
  const input = {
    owner: repository.owner,
    repo: repository.name,
    expectedRepositoryId,
  };
  const retainedScope = runScopeLabel({ ...filters, workflowId: undefined });
  const ref = filters?.branch ? `refs/heads/${filters.branch}` : undefined;
  const openYaml = (workflowId: number) =>
    void openTool("open_repository_workflow", { ...input, workflowId, ref });
  const choose = (workflowId?: number) =>
    void openTool("list_workflow_runs", {
      ...input,
      ...filters,
      workflowId,
      page: 1,
    });
  return (
    <section className="ci-view" aria-label="Repository workflows">
      <header className="ci-section-title">
        <h2>Workflows</h2>
        <span>{view.total} registered</span>
      </header>
      {retainedScope && (
        <p className="catalog-scope">Run filters · {retainedScope}</p>
      )}
      {view.workflows.length ? (
        <ul className="workflow-catalog">
          {view.workflows.map((workflow) => (
            <li key={workflow.id}>
              <button
                type="button"
                disabled={!canChangeScope}
                aria-label={`View runs for ${workflow.name} · workflow ${workflow.id}`}
                onClick={() => choose(workflow.id)}
              >
                <span className="catalog-file-icon" aria-hidden="true">
                  <FileCode />
                </span>
                <span className="catalog-file">
                  <strong>{workflow.name}</strong>
                  <code>{workflow.path}</code>
                </span>
                <span className="catalog-provider-id">#{workflow.id}</span>
                <span
                  className="catalog-state"
                  data-active={workflow.state === "active"}
                >
                  {workflow.state === "active"
                    ? "Active"
                    : workflow.state === "disabled_manually"
                      ? "Manually disabled"
                      : workflow.state.replaceAll("_", " ")}
                </span>
                <ChevronRight className="catalog-open" aria-hidden="true" />
              </button>
              <Button
                color="secondary"
                size="sm"
                variant="outline"
                disabled={!canChangeScope}
                aria-label={`Open YAML for ${workflow.name} · workflow ${workflow.id}`}
                className="catalog-source"
                onClick={() => openYaml(workflow.id)}
              >
                Open YAML
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p>GitHub returned no workflows on this page.</p>
      )}
      <BrowsePages
        page={view.page}
        next={view.hasNextPage}
        label="Workflow pages"
        onPage={(page) =>
          void openTool("list_repository_workflows", {
            ...input,
            filters,
            page,
          })
        }
      />
      {canChangeScope && (
        <div className="ci-actions">
          <Button
            color="secondary"
            variant="outline"
            size="sm"
            onClick={() => choose()}
          >
            View runs across workflows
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
      )}
    </section>
  );
}
